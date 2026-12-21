//go:build unix

package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
)

// The relay forwards newline-delimited JSON-RPC (MCP's stdio framing) between
// the host on stdin/stdout and an upstream: the daemon's socket, or a local
// `serve` when the daemon cannot be used. It reads just enough of each message
// (id and method) to survive the upstream going away mid-session:
//
//   - requests the host is waiting on are failed, so the host is not left
//     hanging, and responses meant for a gone connection are dropped;
//   - on a new connection the host's initialize is replayed under the relay's
//     own id, its answer swallowed, and the host told its tool list changed
//     (the tools it had activated went with the old session).
//
// If the daemon never answered anything, nothing has been lost yet: the
// session is handed whole to a local `serve` instead.

type message struct {
	id     json.RawMessage
	method string
}

func (m message) hasID() bool      { return len(m.id) > 0 && string(m.id) != "null" }
func (m message) isRequest() bool  { return m.hasID() && m.method != "" }
func (m message) isResponse() bool { return m.hasID() && m.method == "" }

func parse(line []byte) message {
	var m struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
	}
	_ = json.Unmarshal(line, &m)
	return message{id: bytes.TrimSpace(m.ID), method: m.Method}
}

// event is a line from upstream number gen, or its loss (err set).
type event struct {
	gen  int
	line []byte
	err  error
}

type upstream struct {
	rw     io.ReadWriteCloser
	writes chan []byte
}

func newUpstream(rw io.ReadWriteCloser, gen int, events chan<- event) *upstream {
	up := &upstream{rw: rw, writes: make(chan []byte, 256)}
	go func() {
		in := bufio.NewReaderSize(rw, 64*1024)
		for {
			line, err := in.ReadBytes('\n')
			if line = bytes.TrimRight(line, "\r\n"); len(line) > 0 {
				events <- event{gen: gen, line: line}
			}
			if err != nil {
				events <- event{gen: gen, err: err}
				return
			}
		}
	}()
	go func() {
		for b := range up.writes {
			if _, err := rw.Write(b); err != nil {
				// The reader sees the same failure and reports it.
				for range up.writes {
				}
				return
			}
		}
	}()
	return up
}

func (u *upstream) send(line []byte) {
	u.writes <- append(append([]byte{}, line...), '\n')
}

func (u *upstream) close() {
	close(u.writes)
	u.rw.Close()
}

type relay struct {
	cfg    config
	socket string
	out    *bufio.Writer

	up     *upstream
	gen    int
	events chan event
	local  bool

	initReq  []byte
	initNote []byte
	// Request ids the host sent and the upstream has not answered.
	hostPending map[string]bool
	// Request ids the upstream sent and the host has not answered.
	upPending map[string]bool
	// Host lines held while a new upstream is being initialized.
	queue [][]byte
	// The id a replayed initialize went out under; its answer is the relay's.
	replayID  string
	replaying bool
	// Whether any upstream has said anything yet, and what the first was sent.
	answered  bool
	sentFirst [][]byte
	failures  int
}

func (r *relay) loop(stdin io.Reader) error {
	r.hostPending = map[string]bool{}
	r.upPending = map[string]bool{}
	r.events = make(chan event, 64)

	host := make(chan []byte)
	go func() {
		in := bufio.NewReaderSize(stdin, 64*1024)
		for {
			line, err := in.ReadBytes('\n')
			if line = bytes.TrimRight(line, "\r\n"); len(line) > 0 {
				host <- line
			}
			if err != nil {
				close(host)
				return
			}
		}
	}()

	if err := r.connect(false); err != nil {
		return err
	}
	for {
		select {
		case line, ok := <-host:
			if !ok {
				// The host hung up; the session is over.
				if r.up != nil {
					r.up.close()
				}
				return nil
			}
			r.fromHost(line)
		case ev := <-r.events:
			if ev.gen != r.gen {
				continue
			}
			if ev.err != nil {
				if err := r.lost(); err != nil {
					return err
				}
				continue
			}
			r.fromUpstream(ev.line)
		}
	}
}

// connect opens a new upstream: the daemon, unless it cannot be reached or
// the relay has already given up on it.
func (r *relay) connect(replay bool) error {
	var rw io.ReadWriteCloser
	if !r.local {
		conn, err := r.dialDaemon()
		if err == nil {
			rw = conn
		} else {
			fmt.Fprintf(os.Stderr, "autorouter relay: %v; serving this session locally\n", err)
			r.local = true
		}
	}
	if r.local {
		child, err := r.serveLocally()
		if err != nil {
			return fmt.Errorf("starting autorouter serve: %w", err)
		}
		rw = child
	}
	r.gen++
	r.up = newUpstream(rw, r.gen, r.events)
	if !r.local {
		hello, _ := json.Marshal(map[string]any{"v": 1, "cwd": workspace(), "pid": os.Getpid(), "relay": version, "env": sessionValues()})
		r.up.send(hello)
	}
	if replay && r.initReq != nil {
		r.replayID = fmt.Sprintf("%q", fmt.Sprintf("autorouter-relay-%d", r.gen))
		r.replaying = true
		r.up.send(withID(r.initReq, r.replayID))
		return nil
	}
	r.flush()
	return nil
}

func (r *relay) flush() {
	queued := r.queue
	r.queue = nil
	for _, line := range queued {
		r.forward(line)
	}
}

func (r *relay) forward(line []byte) {
	if !r.answered {
		r.sentFirst = append(r.sentFirst, line)
	}
	r.up.send(line)
}

func (r *relay) fromHost(line []byte) {
	m := parse(line)
	switch {
	case m.method == "initialize" && m.hasID():
		r.initReq = line
	case m.method == "notifications/initialized":
		r.initNote = line
	}
	if m.isRequest() {
		r.hostPending[string(m.id)] = true
	}
	if m.isResponse() {
		if !r.upPending[string(m.id)] {
			return // asked by an upstream that is gone
		}
		delete(r.upPending, string(m.id))
	}
	if r.up == nil || r.replaying {
		r.queue = append(r.queue, line)
		return
	}
	r.forward(line)
}

func (r *relay) fromUpstream(line []byte) {
	m := parse(line)
	if r.replaying && m.isResponse() && string(m.id) == r.replayID {
		r.replaying = false
		if r.initNote != nil {
			r.up.send(r.initNote)
		}
		r.flush()
		r.toHost([]byte(`{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}`))
		r.toHost([]byte(`{"jsonrpc":"2.0","method":"notifications/prompts/list_changed"}`))
		return
	}
	r.answered = true
	r.sentFirst = nil
	r.failures = 0
	if m.isResponse() {
		delete(r.hostPending, string(m.id))
	}
	if m.isRequest() {
		r.upPending[string(m.id)] = true
	}
	r.toHost(line)
}

// lost handles the upstream going away.
func (r *relay) lost() error {
	r.up.close()
	r.up = nil
	r.replaying = false
	r.upPending = map[string]bool{}

	// The daemon took the session and never said a word: most likely it could
	// not build a router for this folder. Nothing the host saw depends on it,
	// so a local serve gets everything it was sent, as if it had been first.
	if !r.answered && !r.local {
		r.local = true
		resend := append(r.sentFirst, r.queue...)
		r.sentFirst, r.queue = nil, resend
		return r.connect(false)
	}

	for id := range r.hostPending {
		r.toHost([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%s,"error":{"code":-32603,"message":"autorouter restarted while this request was running; send it again"}}`, id)))
	}
	r.hostPending = map[string]bool{}

	r.failures++
	if r.failures > 3 {
		if r.local {
			return fmt.Errorf("autorouter stopped %d times in a row; giving up", r.failures)
		}
		r.local = true
	}
	return r.connect(true)
}

func (r *relay) toHost(line []byte) {
	r.out.Write(line)
	r.out.WriteByte('\n')
	r.out.Flush()
}

// withID returns the message with its id replaced.
func withID(line []byte, id string) []byte {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(line, &fields); err != nil {
		return line
	}
	fields["id"] = json.RawMessage(id)
	out, err := json.Marshal(fields)
	if err != nil {
		return line
	}
	return out
}
