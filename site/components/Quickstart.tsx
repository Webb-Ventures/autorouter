"use client";

import { useRef, useState } from "react";
import { CLIENTS } from "@/lib/content";
import { SITE } from "@/lib/site";
import { CopyButton } from "./CopyButton";
import { Logo } from "./Logo";

type Target = (typeof CLIENTS)[number]["id"];

/** The three setup commands, written for whichever client is picked. */
export function Quickstart() {
  const [target, setTarget] = useState<Target>("claude");
  const code = useRef<HTMLElement>(null);

  const steps = [
    { note: "Install the router", command: SITE.install },
    { note: "Register it with your client", command: `autorouter init --target ${target}` },
    { note: "Move your servers, skills and plugins behind it", command: `autorouter adopt --target ${target}` },
  ];

  return (
    <div className="quickstart">
      <fieldset className="tabs">
        <legend className="visually-hidden">Your client</legend>
        {CLIENTS.map((client) => (
          <label key={client.id}>
            <input
              type="radio"
              name="client"
              value={client.id}
              checked={target === client.id}
              onChange={() => setTarget(client.id)}
            />
            <span>
              <Logo path={client.logo} />
              {client.label}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="terminal">
        <pre>
          <code ref={code}>
            {steps.map((step, i) => (
              <span key={step.note}>
                <span className="dim"># {step.note}</span>
                {"\n"}
                {step.command}
                {i < steps.length - 1 ? "\n\n" : ""}
              </span>
            ))}
          </code>
        </pre>
        <CopyButton text={steps.map((step) => step.command).join("\n")} selects={code} />
      </div>
    </div>
  );
}
