//go:build unix

// Command autorouter-relay is what a harness session runs as its autorouter
// MCP server. It holds nothing: it finds (or starts) the one autorouter daemon
// for this user, tells it which folder the session is in, and
// passes MCP messages both ways. A whole `autorouter serve` per session cost
// ~150 MB of Node; this costs a few MB.
//
// It reads relay.json next to its own executable, which the Node CLI writes
// when it installs the relay: how to run the CLI, and its version.
package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

var version = "dev"

// config is relay.json.
type config struct {
	Node    string   `json:"node"`
	Args    []string `json:"args"` // before the command: the CLI script, and tsx's loader from source
	Version string   `json:"version"`
}

// daemonEnv decides which daemon a session reaches: where the socket lives and
// whose files it reads. One daemon serves every other session of the user.
var daemonEnv = []string{"HOME", "AUTOROUTER_HOME"}

// sessionEnv is what else changes what the router reads or how it behaves.
// These used to name the socket too, so a second Claude install
// (CLAUDE_CONFIG_DIR) or a Codex session (its own AUTOROUTER_* settings) got a
// daemon of its own, each starting its own copy of every downstream server.
// Now they go in the hello and the daemon applies them to that session alone.
// Every AUTOROUTER_* variable but AUTOROUTER_HOME is one too. PATH is left out
// on purpose: it differs between shells for reasons that do not matter here.
// Keep in step with SESSION_ENV in src/util/env.ts.
var sessionEnv = []string{
	"CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "CMUX_SURFACE_ID",
	"CMUX_CUA_SOCKET_PATH", "CMUX_BUNDLED_CLI_PATH", "OPENAI_API_KEY", "ANTHROPIC_API_KEY",
	"VOYAGE_API_KEY", "OLLAMA_HOST", "NPM_CONFIG_REGISTRY",
}

// sessionValues is the set session variables, for the hello.
func sessionValues() map[string]string {
	out := map[string]string{}
	for _, kv := range os.Environ() {
		name, value, ok := strings.Cut(kv, "=")
		if !ok {
			continue
		}
		if strings.HasPrefix(name, "AUTOROUTER_") && name != "AUTOROUTER_HOME" {
			out[name] = value
		}
	}
	for _, name := range sessionEnv {
		if value, set := os.LookupEnv(name); set {
			out[name] = value
		}
	}
	return out
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--version" {
		fmt.Println(version)
		return
	}
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "autorouter relay: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	dir := filepath.Dir(exe)
	cfg, err := readConfig(filepath.Join(dir, "relay.json"))
	if err != nil {
		return fmt.Errorf("%w (run `autorouter init` again to reinstall the relay)", err)
	}
	socket := socketPath(cfg, filepath.Join(filepath.Dir(dir), "run"))
	if len(os.Args) > 1 && os.Args[1] == "--socket" {
		fmt.Println(socket)
		return nil
	}
	r := &relay{cfg: cfg, socket: socket, out: bufio.NewWriter(os.Stdout)}
	return r.loop(os.Stdin)
}

func readConfig(path string) (config, error) {
	var cfg config
	data, err := os.ReadFile(path)
	if err != nil {
		return cfg, err
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return cfg, fmt.Errorf("%s: %w", path, err)
	}
	if cfg.Node == "" || len(cfg.Args) == 0 {
		return cfg, fmt.Errorf("%s: node and args are required", path)
	}
	return cfg, nil
}

// socketPath names the daemon for this user, home and installed version.
// Values are hashed, never written anywhere.
func socketPath(cfg config, runDir string) string {
	h := sha256.New()
	fmt.Fprintf(h, "%s\x00%s\x00%s\x00", cfg.Version, cfg.Node, strings.Join(cfg.Args, "\x01"))
	// The CLI as it is on disk now. Upgrading the package in place keeps its
	// path, and sessions must then reach a daemon running the new code, not
	// the old one, which exits once its own sessions have gone.
	if info, err := os.Stat(cfg.Args[len(cfg.Args)-1]); err == nil {
		fmt.Fprintf(h, "%d:%d\x00", info.ModTime().UnixNano(), info.Size())
	}
	for _, name := range daemonEnv {
		value, set := os.LookupEnv(name)
		fmt.Fprintf(h, "%s=%t:%s\x00", name, set, value)
	}
	name := hex.EncodeToString(h.Sum(nil))[:16] + ".sock"
	if path := filepath.Join(runDir, name); len(path) <= maxSocketPath {
		return path
	}
	// A deep home (a temp folder on macOS, a long AUTOROUTER_HOME) leaves no
	// room in sun_path, and the socket could not be bound or reached there.
	return filepath.Join("/tmp", fmt.Sprintf("autorouter-%d", os.Getuid()), name)
}

// maxSocketPath is what sun_path holds less its terminating NUL: 104 bytes on
// macOS and the BSDs, 108 on Linux. The smaller one is used everywhere.
const maxSocketPath = 103

// privateDir makes dir, or checks the one there, as a directory only this user
// can enter. A socket in /tmp would otherwise be one another user could plant
// first, and the session's traffic would go to them.
func privateDir(dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !info.IsDir() || !ok || int(st.Uid) != os.Getuid() {
		return fmt.Errorf("%s is not a directory of this user's; not using it for the daemon's socket", dir)
	}
	if info.Mode().Perm()&0o077 != 0 {
		return os.Chmod(dir, 0o700)
	}
	return nil
}

// workspace is the folder the session is in, as `serve` would have found it.
func workspace() string {
	if dir := os.Getenv("CLAUDE_PROJECT_DIR"); dir != "" {
		if abs, err := filepath.Abs(dir); err == nil {
			return abs
		}
	}
	dir, _ := os.Getwd()
	return dir
}

// dialDaemon connects to the daemon, starting it if nothing answers.
func (r *relay) dialDaemon() (net.Conn, error) {
	if err := privateDir(filepath.Dir(r.socket)); err != nil {
		return nil, err
	}
	if conn, err := net.Dial("unix", r.socket); err == nil {
		return conn, nil
	}
	// One relay starts it; the others wait for the socket. A lock older than
	// the start timeout belongs to a relay that died trying.
	lock := r.socket + ".lock"
	if info, err := os.Stat(lock); err == nil && time.Since(info.ModTime()) > startTimeout {
		os.Remove(lock)
	}
	if f, err := os.OpenFile(lock, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600); err == nil {
		f.Close()
		defer os.Remove(lock)
		if err := r.startDaemon(); err != nil {
			return nil, err
		}
	}
	deadline := time.Now().Add(startTimeout)
	for {
		conn, err := net.Dial("unix", r.socket)
		if err == nil {
			return conn, nil
		}
		if time.Now().After(deadline) {
			return nil, fmt.Errorf("daemon did not answer on %s: %w (log: %s.log)", r.socket, err, r.socket)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

const startTimeout = 30 * time.Second

func (r *relay) startDaemon() error {
	logFile, err := os.OpenFile(r.socket+".log", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer logFile.Close()
	args := append(append([]string{}, r.cfg.Args...), "daemon", "--socket", r.socket)
	cmd := exec.Command(r.cfg.Node, args...)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	// Its own session, so it outlives this relay and the harness that started it.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if home, err := os.UserHomeDir(); err == nil {
		cmd.Dir = home
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("starting the daemon: %w", err)
	}
	return cmd.Process.Release()
}

// serveLocally runs `autorouter serve` as a child, for when the daemon cannot
// be used. It costs what a session always used to.
func (r *relay) serveLocally() (io.ReadWriteCloser, error) {
	args := append(append([]string{}, r.cfg.Args...), "serve")
	cmd := exec.Command(r.cfg.Node, args...)
	cmd.Stderr = os.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return &child{cmd: cmd, w: stdin, r: stdout}, nil
}

type child struct {
	cmd *exec.Cmd
	w   io.WriteCloser
	r   io.ReadCloser
}

func (c *child) Read(p []byte) (int, error)  { return c.r.Read(p) }
func (c *child) Write(p []byte) (int, error) { return c.w.Write(p) }
func (c *child) Close() error {
	c.w.Close()
	done := make(chan struct{})
	go func() { c.cmd.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		c.cmd.Process.Kill()
	}
	return nil
}
