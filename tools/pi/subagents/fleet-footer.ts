import { stripVTControlCharacters } from "node:util";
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
              return publish(label) && (label || count === 0 || capacityOnly || workflowOnly) ? [] : lines;
            },
            invalidate: () => widget.invalidate(),
            dispose() {
              publish();
              widget.dispose?.();
            },
          };
        }, options);
      };
      view = new Proxy(ui, { get: (target, key, receiver) => key === "setWidget" ? setWidget : Reflect.get(target, key, receiver) });
      wrapped.set(ui, view);
    }
    return new Proxy(ctx, { get: (target, key, receiver) => key === "ui" ? view : Reflect.get(target, key, receiver) });
  };
}
