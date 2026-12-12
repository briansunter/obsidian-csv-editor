import { createContext, type RefObject } from "react";

/**
 * Holds a function that commits the open cell editor's text into the grid, or
 * null when no editor is open. The grid buffers typed text until the editor
 * closes, so CSVEditorApp calls this before flushing to disk on close/quit.
 */
export type EditorCommitRef = RefObject<(() => void) | null>;

export const EditorCommitContext = createContext<EditorCommitRef | null>(null);
