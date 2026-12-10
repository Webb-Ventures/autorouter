"use client";

import { useRef } from "react";
import { CopyButton, replay } from "./CopyButton";

/** The install command with a button that copies it; the bar rings when it has. */
export function InstallCommand({ command }: { command: string }) {
  const bar = useRef<HTMLDivElement>(null);
  const code = useRef<HTMLElement>(null);
  return (
    <div className="install" ref={bar}>
      <code ref={code}>{command}</code>
      <CopyButton text={command} selects={code} onCopied={() => replay(bar.current, "copied")} />
    </div>
  );
}
