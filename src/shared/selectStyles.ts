/** Shared by the desktop renderer and first-party workspaces with a shadow root. */
export const selectStyles = `
@supports (appearance: base-select) {
  select:not([multiple], [size]:not([size="0"], [size="1"]), [hidden], [aria-hidden="true"]) {
    &, &::picker(select) { appearance: base-select; }
    /* Clamp the browser's inner label too, so a long ID leaves the chevron visible. */
    display: -webkit-inline-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 1;
    align-content: center;
    position: relative;
    padding-inline-end: 24px;
    overflow: hidden;
    overflow-wrap: anywhere;
    white-space: normal;
    cursor: pointer;

    &::picker-icon {
      content: "";
      position: absolute;
      inset-inline-end: 10px;
      top: 50%;
      width: 7px;
      height: 7px;
      border: solid var(--theme-muted);
      border-width: 0 1.5px 1.5px 0;
      transform: translateY(-70%) rotate(45deg);
    }
    &:open::picker-icon { transform: translateY(-30%) rotate(225deg); }
    &:is(:focus-visible, :open) { box-shadow: inset 0 0 0 1px var(--theme-focus); }
    &:disabled { cursor: default; color: var(--theme-muted); }

    &::picker(select) {
      box-sizing: border-box;
      inline-size: max-content;
      min-inline-size: anchor-size(self-inline);
      max-inline-size: min(max(30rem, anchor-size(self-inline)), calc(100vw - 12px));
      max-block-size: min(320px, 100%);
      margin-block: 4px;
      padding: 4px;
      overflow: auto;
      overscroll-behavior: contain;
      border: 1px solid var(--theme-line);
      border-radius: 9px;
      color: var(--theme-text);
      background: var(--mm-floating-surface, var(--theme-raised));
      backdrop-filter: var(--mm-floating-filter, none);
      box-shadow: 0 6px 20px color-mix(in srgb, var(--theme-shadow) 14%, transparent);
      font: inherit;
      font-size: max(12px, 1em);
      font-weight: 400;
      text-align: start;
      white-space: normal;
    }
    & optgroup { padding-block: 4px; color: var(--theme-muted); }
    & option {
      position: relative;
      box-sizing: border-box;
      min-block-size: 30px;
      align-items: center;
      padding: 5px 30px 5px 9px;
      border-radius: 5px;
      background: transparent;
      color: var(--theme-text);
      font-weight: 400;
      line-height: 1.45;
      white-space: normal;
      overflow-wrap: anywhere;
      cursor: pointer;
    }
    & option:enabled:hover, & option:focus-visible { background: var(--theme-panel); }
    & option:checked { background: var(--theme-selected); color: var(--theme-accent); }
    & option:focus-visible { box-shadow: inset 0 0 0 1px var(--theme-focus); }
    & option::checkmark {
      position: absolute;
      inset-inline-end: 10px;
      color: currentColor;
    }
    & option:disabled { color: var(--theme-muted); cursor: default; }
  }
  @media (forced-colors: active) {
    select:focus-visible, select option:focus-visible { outline: 2px solid Highlight !important; outline-offset: -2px; }
    select option:disabled { color: GrayText; }
  }
}
`
