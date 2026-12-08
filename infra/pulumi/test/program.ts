// Runs src/index.ts under Pulumi's mocks for one stack and records what it registers: each
// resource's type, name, inputs and dependencies, plus the stack's outputs. (From
// mergepond/infra/pulumi/test/program.ts.)
import * as pulumi from "@pulumi/pulumi";
import { vi } from "vitest";

export interface Registered {
  type: string;
  name: string;
  inputs: Record<string, any>;
  /** The URNs this resource waits for. */
  dependencies: string[];
}

export interface Program {
  registered: Registered[];
  outputs: Record<string, unknown>;
}

/** The parts of Pulumi's RegisterResourceRequest these tests read. */
interface RegisterRequest {
  getType(): string;
  getName(): string;
  getDependenciesList(): string[];
}

const LIST_POLICIES = "cloudflare:index/getZeroTrustAccessPolicies:getZeroTrustAccessPolicies";

/**
 * Loads the program for `stack` with `config` (keys without the `autorouter:` prefix), all
 * secret. `policies` is what the account's Access policies list answers.
 */
export async function loadProgram(
  stack: string,
  config: Record<string, string>,
  policies: { id: string; name: string; decision: string }[] = [],
): Promise<Program> {
  const inputs = new Map<string, Record<string, any>>();
  const registered: Registered[] = [];
  const keys = Object.keys(config).map((k) => `autorouter:${k}`);
  pulumi.runtime.setAllConfig(Object.fromEntries(Object.entries(config).map(([k, v]) => [`autorouter:${k}`, v])), keys);
  await pulumi.runtime.setMocks(
    {
      newResource: (args) => {
        inputs.set(`${args.type}::${args.name}`, args.inputs);
        const extra: Record<string, string> = {};
        if (args.type === "cloudflare:index/zeroTrustAccessServiceToken:ZeroTrustAccessServiceToken") {
          Object.assign(extra, { clientId: `${args.name}.access`, clientSecret: `${args.name}-secret` });
        }
        return { id: `${args.name}-id`, state: { ...args.inputs, ...extra } };
      },
      call: (args) => (args.token === LIST_POLICIES ? { ...args.inputs, results: policies } : args.inputs),
    },
    "autorouter",
    stack,
    false,
  );

  // The mock monitor sees every registration request; keep the dependencies the mocks don't pass on.
  const monitor = pulumi.runtime.getMonitor() as unknown as {
    registerResource: (req: RegisterRequest, cb: unknown) => unknown;
  };
  const register = monitor.registerResource.bind(monitor);
  monitor.registerResource = (req: RegisterRequest, cb: unknown) => {
    registered.push({
      type: req.getType(),
      name: req.getName(),
      inputs: {},
      dependencies: [...req.getDependenciesList()].sort(),
    });
    return register(req, cb);
  };

  vi.resetModules();
  const module = (await import("../src/index.ts")) as Record<string, unknown>;
  // Let the registrations settle.
  await new Promise((r) => setTimeout(r, 50));

  for (const r of registered) r.inputs = inputs.get(`${r.type}::${r.name}`) ?? {};

  const outputs: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(module)) {
    if (value === undefined) continue;
    outputs[key] = pulumi.Output.isInstance(value)
      ? await new Promise((r) => (value as pulumi.Output<unknown>).apply(r))
      : value;
  }
  return { registered, outputs };
}
