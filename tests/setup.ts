import "@testing-library/jest-dom";

// Obsidian provides activeDocument / activeWindow globals (popout-aware).
(globalThis as unknown as { activeDocument: Document }).activeDocument ??= document;
