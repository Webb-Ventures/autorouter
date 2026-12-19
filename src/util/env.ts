import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The environment a daemon session runs under.
 *
 * One daemon serves every session of a user, but sessions do not all share an
 * environment: a second Claude install (CLAUDE_CONFIG_DIR), a Codex session
 * with its own AUTOROUTER_SELECTOR_MODEL, a shell with an API key set. The
 * relay used to hash these into the socket name, so each combination got a
 * daemon of its own, each with its own copy of every downstream server. Now
 * the relay sends them in its hello, and the daemon runs that session's work
 * with them in place of its own.
 *
 * Only the variables below are per session. Everything else (PATH, HOME, and
 * AUTOROUTER_HOME, which decides where the daemon's socket lives) is the
 * daemon's.
 */
export const SESSION_ENV = [
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "CMUX_SURFACE_ID",
  "CMUX_CUA_SOCKET_PATH",
  "CMUX_BUNDLED_CLI_PATH",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "VOYAGE_API_KEY",
  "OLLAMA_HOST",
  "NPM_CONFIG_REGISTRY",
] as const;

/** Whether `name` is decided by the session rather than the daemon. */
export function isSessionVar(name: string): boolean {
  if (name.startsWith("AUTOROUTER_")) return name !== "AUTOROUTER_HOME";
  return (SESSION_ENV as readonly string[]).includes(name);
}

/** A session's values: a name absent here is unset for that session. */
export type SessionEnv = Record<string, string>;

const store = new AsyncLocalStorage<{ env: SessionEnv; identity: string }>();
let installed = false;

/**
 * Makes process.env answer with the current session's values for the session
 * variables, for code that reads it directly and for anything that copies it
 * (`{ ...process.env }`). Outside a session it is the process's own
 * environment, unchanged.
 *
 * A child process sees the session only when it is given a copy: from Node
 * 24.24 a spawn with no `env` passes the environment Node started with, not
 * whatever process.env has been replaced by. So every spawn here passes one
 * (`childEnv()`, or a spread of process.env).
 */
export function installSessionEnv(): void {
  if (installed) return;
  installed = true;
  const base = process.env;
  const session = () => store.getStore()?.env;
  process.env = new Proxy(base, {
    get(target, key) {
      const env = session();
      if (env && typeof key === "string" && isSessionVar(key)) return env[key];
      return Reflect.get(target, key);
    },
    has(target, key) {
      const env = session();
      if (env && typeof key === "string" && isSessionVar(key)) return key in env;
      return Reflect.has(target, key);
    },
    ownKeys(target) {
      const env = session();
      if (!env) return Reflect.ownKeys(target);
      const own = Reflect.ownKeys(target).filter((k) => typeof k !== "string" || !isSessionVar(k));
      return [...new Set([...own, ...Object.keys(env)])];
    },
    getOwnPropertyDescriptor(target, key) {
      const env = session();
      if (env && typeof key === "string" && isSessionVar(key)) {
        return key in env ? { value: env[key], writable: true, enumerable: true, configurable: true } : undefined;
      }
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  }) as NodeJS.ProcessEnv;
}

/**
 * The environment to hand a child process: process.env as the current session
 * sees it. Pass it as `env` rather than leaving `env` out, which on newer Node
 * gives the child the daemon's own values instead (see installSessionEnv).
 */
export function childEnv(): NodeJS.ProcessEnv {
  return { ...process.env };
}

/** Keeps only the session variables, as strings. Anything else a relay sent is ignored. */
export function sessionEnvFrom(raw: unknown): SessionEnv {
  const out: SessionEnv = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (isSessionVar(name) && typeof value === "string") out[name] = value;
  }
  return out;
}

/** A stable name for a session environment: equal envs, equal identities. */
export function identityOf(env: SessionEnv): string {
  return JSON.stringify(Object.keys(env).sort().map((k) => [k, env[k]]));
}

/** Runs `fn`, and everything it starts, under `env`. */
export function withSessionEnv<T>(env: SessionEnv, fn: () => T): T {
  return store.run({ env, identity: identityOf(env) }, fn);
}

/**
 * The current session's identity, or "" outside one (`serve`, the CLI, and the
 * daemon's own work). Part of the key for anything shared across sessions that
 * depends on the environment: a downstream process inherits it.
 */
export function envIdentity(): string {
  return store.getStore()?.identity ?? "";
}
