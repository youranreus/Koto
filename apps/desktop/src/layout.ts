interface StoredPane {
  size: number;
  mode: "split" | "collapsed" | "maximized";
}

export interface WorkspaceLayout {
  sidebar: StoredPane;
  right: StoredPane;
  pinned: readonly string[];
  selected: string | null;
}

export function defaultLayout(): WorkspaceLayout {
  return {
    sidebar: { size: 270, mode: "split" },
    right: { size: 420, mode: "collapsed" },
    pinned: [],
    selected: null,
  };
}

function pane(value: StoredPane) {
  return (
    value &&
    Object.keys(value).length === 2 &&
    ["split", "collapsed", "maximized"].includes(value.mode) &&
    Number.isInteger(value.size) &&
    value.size >= 0 &&
    value.size <= 65536
  );
}

// Only tab identities are durable. File versions, authorization and contents
// cannot be inferred from a saved tab and are rechecked by the owning page.
export function parseLayout(value: unknown): WorkspaceLayout {
  const state = value as WorkspaceLayout;
  if (
    !state ||
    Object.keys(state).length !== 4 ||
    !pane(state.sidebar) ||
    state.sidebar.mode === "maximized" ||
    !pane(state.right) ||
    !Array.isArray(state.pinned) ||
    state.pinned.length > 512 ||
    new Set(state.pinned).size !== state.pinned.length ||
    !Array.from(state.pinned).every(
      (id) => typeof id === "string" && !!id.trim() && id.length <= 4096 && !id.includes("\0"),
    ) ||
    !(state.selected === null || state.pinned.includes(state.selected))
  )
    throw Error("invalid_layout");
  return state;
}
