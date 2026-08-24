import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'

export const STYLE_ID = 'dsh-auto-review-client-style'

export const STYLE = `
.auto-review-settings,.auto-review-card{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:12px;overflow:hidden;transition:border-color .16s,background .16s}
.auto-review-card{box-sizing:border-box;flex:none;margin:0 auto;width:calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));max-width:calc(var(--dsh-composer-card-max-width) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));border-color:var(--dsw-alias-border-l1);background:var(--dsw-specific-tip)}
.auto-review-disclosure{width:100%;appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-primary);display:flex;align-items:center;gap:12px;padding:14px 16px;text-align:left;cursor:pointer;font:inherit}
.auto-review-disclosure:hover{background:var(--dsw-alias-interactive-bg-hover)}.auto-review-disclosure:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.auto-review-settings-head-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}.auto-review-disclosure-title{font-size:15px;line-height:1.4;font-weight:600;color:var(--dsw-alias-label-primary)}.auto-review-disclosure-summary{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1.5;min-width:0}.auto-review-card .auto-review-disclosure-summary{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1}
.auto-review-badge{flex:none;border-radius:999px;padding:2px 8px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap}
.auto-review-chevron{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .16s ease}.auto-review-chevron[data-open=true]{transform:rotate(180deg)}
.auto-review-body{border-top:1px solid var(--dsw-alias-border-l2);margin:0 16px;padding:14px 0 12px;display:flex;flex-direction:column;gap:16px}
.auto-review-grid{display:grid;grid-template-columns:minmax(120px,auto) 1fr;gap:8px 16px;margin:0}.auto-review-grid dt{color:var(--dsw-alias-label-tertiary)}.auto-review-grid dd{margin:0;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.auto-review-settings-groups{display:flex;flex-direction:column;gap:18px}.auto-review-settings-group{display:flex;flex-direction:column;gap:10px}.auto-review-settings-group-head{display:flex;align-items:center;gap:10px}.auto-review-settings-group-head h4{font:inherit;font-weight:600;color:var(--dsw-alias-label-primary);margin:0 auto 0 0}.auto-review-settings-group-fields{display:flex;flex-direction:column;gap:12px}
.auto-review-settings-field{display:flex;flex-direction:column;gap:6px;width:100%}.auto-review-settings-label{color:var(--dsw-alias-label-primary)}.auto-review-settings-field small,.auto-review-settings-toggle small{color:var(--dsw-alias-label-tertiary);font-size:12px}
.auto-review-settings-field input,.auto-review-settings-field select{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);border-radius:8px;padding:8px 10px;font:inherit}.auto-review-settings-field input:focus-visible,.auto-review-settings-field select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.auto-review-settings-toggle{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:34px;cursor:pointer}.auto-review-settings-toggle-copy{display:flex;flex-direction:column;gap:3px;min-width:0}.auto-review-switch{position:relative;display:inline-flex;flex:none}.auto-review-switch input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}.auto-review-switch-track{width:38px;height:22px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l3);border-radius:999px;background:var(--dsw-alias-bg-layer-3);padding:2px;transition:background .16s,border-color .16s}.auto-review-switch-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-tertiary);transition:transform .16s,background .16s}.auto-review-switch input:checked+.auto-review-switch-track{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}.auto-review-switch input:checked+.auto-review-switch-track .auto-review-switch-thumb{transform:translateX(16px);background:var(--dsw-alias-label-primary-foreground)}.auto-review-switch input:focus-visible+.auto-review-switch-track{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}.auto-review-settings-toggle:has(input:disabled){opacity:.5;cursor:not-allowed}.auto-review-switch input:disabled{cursor:not-allowed}
.auto-review-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2)}.auto-review-actions button,.auto-review-reset{border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer}.auto-review-actions button:disabled,.auto-review-reset:disabled{opacity:.5;cursor:not-allowed}
.auto-review-error{color:var(--dsw-alias-state-error-primary)}
.auto-review-inspect{align-self:flex-start;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);padding:5px 8px;font:inherit;cursor:pointer}.auto-review-inspect:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
`

export function installAutoReviewStyles(ctx: ClientContext): void {
  ctx.effect(() => {
    if (typeof document === 'undefined') return () => {}
    if (document.getElementById(STYLE_ID) !== null) return () => {}
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.dataset.plugin = 'dsh-auto-review'
    style.textContent = STYLE
    document.head.appendChild(style)
    return () => { style.remove() }
  }, 'auto-review: Client styles')
}
