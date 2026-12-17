// The Worker itself, until wrangler deploys it. (From mergepond/infra/pulumi/src/providers/worker.ts.)
//
// Cloudflare attaches a custom domain only to a Worker that exists, and wrangler
// deploys the Worker after the apply. So before the first deploy this uploads a
// placeholder that answers 503; wrangler's deploy replaces its code. A Worker that
// is there already is left alone, and destroying this never deletes the real one.
//
// Uses CLOUDFLARE_API_TOKEN, as the Cloudflare provider does: it needs Workers
// Scripts: Edit.
import * as pulumi from "@pulumi/pulumi";

export interface WorkerScriptArgs {
  accountId: pulumi.Input<string>;
  /** The Worker's name, from wrangler.jsonc. */
  scriptName: pulumi.Input<string>;
}

interface State {
  accountId: string;
  scriptName: string;
}

export const scriptProvider: pulumi.dynamic.ResourceProvider = {
  async create(inputs: State) {
    const token = process.env.CLOUDFLARE_API_TOKEN;
    if (!token) throw new Error("CLOUDFLARE_API_TOKEN is not set");
    // CLOUDFLARE_API_URL points the tests at a fake Cloudflare.
    const base = process.env.CLOUDFLARE_API_URL ?? "https://api.cloudflare.com/client/v4";
    const url = `${base}/accounts/${inputs.accountId}/workers/scripts/${inputs.scriptName}`;
    const headers = { Authorization: `Bearer ${token}` };

    const found = await fetch(`${url}/settings`, { headers });
    if (found.status === 404) {
      const form = new FormData();
      form.set("metadata", JSON.stringify({ main_module: "placeholder.js", compatibility_date: "2026-11-01" }));
      form.set(
        "placeholder.js",
        new Blob(
          [`export default { fetch: () => new Response("autorouter.dev is being deployed.", { status: 503 }) }`],
          { type: "application/javascript+module" },
        ),
        "placeholder.js",
      );
      const put = await fetch(url, { method: "PUT", headers, body: form });
      if (!put.ok) {
        throw new Error(`Cloudflare PUT ${inputs.scriptName}: HTTP ${put.status} ${(await put.text()).slice(0, 300)}`);
      }
    } else if (!found.ok) {
      throw new Error(`Cloudflare GET ${inputs.scriptName}: HTTP ${found.status} ${(await found.text()).slice(0, 300)}`);
    }
    return { id: `${inputs.accountId}/${inputs.scriptName}`, outs: inputs };
  },

  async diff(_id, olds: State, news: State) {
    const replaces = (["accountId", "scriptName"] as const).filter((k) => olds[k] !== news[k]);
    return { changes: replaces.length > 0, replaces, deleteBeforeReplace: false };
  },

  async delete() {},
};

/** Makes sure the Worker exists, with a placeholder if wrangler hasn't deployed it yet. */
export class WorkerScript extends pulumi.dynamic.Resource {
  constructor(name: string, args: WorkerScriptArgs, opts?: pulumi.CustomResourceOptions) {
    super(scriptProvider, name, args, opts, "cloudflare", "WorkerScript");
  }
}
