import { stripVTControlCharacters } from "node:util";
import { matchesKey } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext, ExtensionUIContext, ExtensionWidgetOptions } from "@earendil-works/pi-coding-agent";

export const fleetFooterEvent = "dotfiles:fleet-footer";
export type FleetFooterUpdate = { label?: string; shown?: boolean };

const fleetWidget = "subagent-fleet-status";
type WidgetFactory = NonNullable<Parameters<ExtensionUIContext["setWidget"]>[1]>;

export function fleetFooterContext(pi: ExtensionAPI) {
  const wrapped = new WeakMap<ExtensionUIContext, ExtensionUIContext>();
  const publish = (label?: string) => {
    const update: FleetFooterUpdate = { label };
    pi.events.emit(fleetFooterEvent, update);
    return update.shown;
  };

  return (ctx: ExtensionContext): ExtensionContext => {
    if (ctx.mode !== "tui") return ctx;
    const ui = ctx.ui;
    let view = wrapped.get(ui);
    if (!view) {
      const setWidget = (key: string, content: WidgetFactory | string[] | undefined, options?: ExtensionWidgetOptions) => {
        if (typeof content !== "function") return ui.setWidget(key, content, options);
        if (key !== fleetWidget) return ui.setWidget(key, content, options);
        ui.setWidget(key, (tui, theme) => {
          const widget = content(tui, theme);
          return {
            render(width) {
              const lines = widget.render(width);
              // FleetView's collapsed summary is one row; leave the interactive roster to the package.
              let summary = lines.length === 1 ? stripVTControlCharacters(lines[0]).trim() : "";
              // Read past truncation before distinguishing capacity-only summaries from pane summaries.
              if (width < 120 && /(?:\.{3}|^\.{1,2})$/.test(summary)) {
                summary = stripVTControlCharacters(widget.render(120)[0] ?? "").trim();
              }
              const count = Number(/^(\d+) active agents?\b/.exec(summary)?.[1]);
              const waiting = /· (\d+) waiting\b/.exec(summary)?.[1];
              const label = count > 0 ? `${count} agent${count === 1 ? "" : "s"}${waiting ? ` · ? ${waiting}` : ""} ↓` : undefined;
              const capacityOnly = /^Async runs \d+\/(?:\d+|∞)(?: · (?:↓ 0 tokens|usage on child rows) · ↓\/← to inspect)?$/.test(summary);
              const workflowOnly = summary === "usage on child rows · ↓/← to inspect";
              if (publish(label) && (label || count === 0 || capacityOnly || workflowOnly)) return [];
              return process.env.PI_LIVE_ID && summary ? lines.map(line => line.replace("↓/← to inspect", "↓ to inspect")) : lines;
            },
            invalidate: () => widget.invalidate(),
            dispose() {
              publish();
              widget.dispose?.();
            },
          };
        }, options);
      };
      const onTerminalInput: ExtensionUIContext["onTerminalInput"] = handler =>
        ui.onTerminalInput(data => matchesKey(data, "left") ? undefined : handler(data));
      view = new Proxy(ui, { get(target, key, receiver) {
        if (key === "setWidget") return setWidget;
        if (key === "onTerminalInput" && process.env.PI_LIVE_ID) return onTerminalInput;
        return Reflect.get(target, key, receiver);
      } });
      wrapped.set(ui, view);
    }
    return new Proxy(ctx, { get: (target, key, receiver) => key === "ui" ? view : Reflect.get(target, key, receiver) });
  };
}
