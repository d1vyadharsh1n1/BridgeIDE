"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import Editor from "@monaco-editor/react";
import * as Y from "yjs";
import { config } from "@/config/constants";

interface CodeEditorProps {
  fileName: string;
  initialContent: string;
  // Provide fileName so parent updates the correct file (avoids closing-over currentFile mixups)
  onContentChange?: (fileName: string, content: string) => void;
  userName?: string;
  clientId?: string; // unique identifier (prefer socket id)
  isTeacher?: boolean;
  isFollowing?: boolean;
  canEdit?: boolean;
  onScrollChange?: (scrollTop: number, scrollLeft: number) => void;
}

const USER_COLORS = [
  "#ff6b6b",
  "#4ecdc4",
  "#45b7d1",
  "#f9ca24",
  "#f0932b",
  "#eb4d4b",
  "#6c5ce7",
  "#a29bfe",
  "#fd79a8",
  "#fdcb6e",
  "#00b894",
  "#00cec9",
  "#0984e3",
];

export default function CodeEditor({
  fileName,
  initialContent,
  onContentChange,
  userName = "User",
  clientId,
  isTeacher = false,
  isFollowing = false,
  canEdit = true,
  onScrollChange,
}: CodeEditorProps) {
  const editorRef = useRef<any>(null);
  const monacoRef = useRef<any>(null);
  const [language, setLanguage] = useState("javascript");
  const ydocRef = useRef<Y.Doc | null>(null);
  const providerRef = useRef<any>(null);
  const bindingRef = useRef<any>(null);
  const [isMounted, setIsMounted] = useState(false);
  const monacoBindingClassRef = useRef<any>(null);
  const undoStackRef = useRef<Array<{ content: string; timestamp: number }>>(
    []
  );
  // Debounce / dedupe for onContentChange to prevent re-initialization loops
  const lastSentContentRef = useRef<string | null>(null);
  const contentDebounceRef = useRef<NodeJS.Timeout | null>(null);
  const userColorRef = useRef<string>(
    USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)]
  );
  // local fallback id; prefer a stable id passed from parent (socket id)
  const userIdRef = useRef<string>(Math.random().toString(36).substr(2, 9));
  const undoManagerRef = useRef<any>(null);

  // Ghost suggestion preview/decoration refs
  const ghostDecorationIdsRef = useRef<string[]>([]);
  const currentGhostRef = useRef<any | null>(null);
  const isUndoingRef = useRef(false);
  const scrollTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    setIsMounted(true);
  }, []);

  // Set Language based on file extension
  useEffect(() => {
    const ext = fileName.split(".").pop()?.toLowerCase();
    const langMap: Record<string, string> = {
      js: "javascript",
      ts: "typescript",
      py: "python",
      cpp: "cpp",
      c: "c",
      java: "java",
      json: "json",
      html: "html",
      css: "css",
      md: "markdown",
    };
    setLanguage(langMap[ext || ""] || "plaintext");
  }, [fileName]);

  const setupBinding = useCallback(() => {
    if (
      !editorRef.current ||
      !ydocRef.current ||
      !providerRef.current ||
      !monacoBindingClassRef.current
    )
      return false;
    if (bindingRef.current) return true;

    try {
      const ytext = ydocRef.current.getText("content");
      const awareness = providerRef.current.awareness;
      const MonacoBinding = monacoBindingClassRef.current;
      const editor = editorRef.current;
      const model = editor.getModel();

      if (!model) return false;

      const binding = new MonacoBinding(
        ytext,
        model,
        new Set([editor]),
        awareness
      );
      bindingRef.current = binding;

      // If the local Monaco model has content but the Y.Text is empty (e.g., user typed
      // before the binding/provider were ready), push the model content into Y.Text so
      // the edits are preserved across file switches and persisted to the CRDT.
      try {
        const modelContent = model.getValue ? model.getValue() : "";
        if (ytext.length === 0 && modelContent && modelContent.length > 0) {
          console.log(
            `[CodeEditor] pushing local model content into ytext for ${documentName} len=${modelContent.length}`
          );
          ytext.insert(0, modelContent);
        }
      } catch (e) {
        // ignore
      }

      // Personal selective UndoManager: track only changes that originate from this binding
      try {
        // Track both the binding (object origin used by y-monaco) and the Y.Doc clientID
        const tracked = new Set<any>([binding]);
        try {
          if (
            ydocRef.current &&
            typeof (ydocRef.current as any).clientID !== "undefined"
          ) {
            tracked.add((ydocRef.current as any).clientID);
          }
        } catch (e) {}
        undoManagerRef.current = new (Y as any).UndoManager(ytext, {
          trackedOrigins: tracked,
        });
      } catch (err) {
        // ignore if UndoManager construction fails
      }

      awareness.setLocalStateField("user", {
        name: userName,
        color: userColorRef.current,
        clientID:
          "" + (providerRef.current?.clientID ?? clientId ?? userIdRef.current),
        isTeacher: isTeacher,
      });

      return true;
    } catch (error) {
      console.error("Error setting up Monaco binding:", error);
      return false;
    }
  }, [userName, isTeacher]);

  // Main Yjs Initialization Logic
  useEffect(() => {
    if (!isMounted || typeof window === "undefined") return;

    let WebsocketProvider: any;
    let MonacoBinding: any;
    let isCleanedUp = false;

    Promise.all([
      import("y-websocket").then((mod) => {
        WebsocketProvider = mod.WebsocketProvider;
      }),
      import("y-monaco").then((mod) => {
        MonacoBinding = mod.MonacoBinding;
        monacoBindingClassRef.current = mod.MonacoBinding;
      }),
    ]).then(() => {
      if (isCleanedUp) return;

      if (bindingRef.current) bindingRef.current.destroy();
      if (providerRef.current) providerRef.current.destroy();
      if (ydocRef.current) ydocRef.current.destroy();

      const ydoc = new Y.Doc();
      ydocRef.current = ydoc;
      const ytext = ydoc.getText("content");

      const documentName = `document-${fileName}`;
      const provider = new WebsocketProvider(
        config.hocuspocusWsUrl,
        documentName,
        ydoc
      );
      providerRef.current = provider;

      // Defensive: wrap the provider's underlying ws.onmessage handler so that malformed
      // Yjs frames (truncated / invalid updates) don't throw uncaught exceptions in the page.
      // We wrap both now and again on connect in case the provider replaces the handler.
      const attachSafeWsHandler = (prov: any) => {
        try {
          const ws = prov?.ws;
          if (!ws) return;
          const origOnMessage = ws.onmessage;
          ws.onmessage = (event: any) => {
            try {
              // optional size info for debugging
              try {
                const d = event?.data;
                let size = 0;
                if (d instanceof ArrayBuffer) size = d.byteLength;
                else if (typeof d === "string") size = d.length;
                else if (d && typeof d.size === "number") size = d.size;
                console.debug(
                  `[CodeEditor] received ws message for ${documentName}, size=${size}`
                );
              } catch (e) {}
              origOnMessage && origOnMessage.call(ws, event);
            } catch (err) {
              console.warn(
                `[CodeEditor] dropped malformed y-websocket message for ${documentName}:`,
                err
              );
            }
          };
        } catch (e) {
          // ignore
        }
      };

      // Attach now
      attachSafeWsHandler(provider);
      // Re-attach when provider connects (in case provider reinstalls handlers)
      try {
        provider.on("status", (event: any) => {
          if (event?.status === "connected") {
            attachSafeWsHandler(provider);
          }
        });
      } catch (e) {}

      // Provider connection status logging and ensure clientID awareness is set when connected
      try {
        provider.on("status", (event: any) => {
          console.log(
            `[CodeEditor] provider status for ${documentName}:`,
            event?.status
          );
          if (event?.status === "connected") {
            try {
              const awareness = provider.awareness;
              // set clientID from provider if available (ensures uniqueness)
              const id = provider.clientID ?? clientId ?? userIdRef.current;
              awareness.setLocalStateField("user", {
                name: userName,
                color: userColorRef.current,
                clientID: id,
                isTeacher: isTeacher,
              });

              // Ensure binding is set up once connected
              setTimeout(() => setupBinding(), 50);
            } catch (err) {
              // ignore
            }
          }
        });
      } catch (err) {
        // ignore if provider doesn't support status events
      }

      // Awareness change handler (logs awareness states for debugging / presence)
      let onAwarenessChange: any = null;
      if (provider && provider.awareness) {
        const awareness = provider.awareness;
        onAwarenessChange = () => {
          try {
            const states = Array.from(awareness.getStates().values());
            console.log("[CodeEditor] awareness change", states);
          } catch (err) {
            // ignore
          }
        };
        awareness.on("change", onAwarenessChange);
      }

      let hasSetInitialContent = false;
      // Store ytext observer in a ref attached to the doc for cleanup
      const yTextObserverRef: { current: any | null } = { current: null };

      provider.on("synced", () => {
        if (isCleanedUp) return;
        console.log(
          `[CodeEditor] synced document ${documentName}, ytext.length=${ytext.length}`
        );
        // Only seed initial content if this client is a teacher to avoid races that overwrite others
        if (
          ytext.length === 0 &&
          initialContent &&
          !hasSetInitialContent &&
          isTeacher
        ) {
          ytext.insert(0, initialContent);
          hasSetInitialContent = true;
        }

        setupBinding();

        // Setup Y.Text observer to forward content changes to parent (incremental updates are handled by Yjs)
        try {
          // clean previous observer if any
          if (yTextObserverRef.current) {
            try {
              ytext.unobserve(yTextObserverRef.current);
            } catch (e) {}
            yTextObserverRef.current = null;
          }

          const yObserver = (event: any) => {
            try {
              const content = ytext.toString();
              const modelUri = editorRef.current?.getModel()?.uri?.path;
              console.log(
                `[CodeEditor] content update for ${documentName} (${fileName}) len=${content.length} model=${modelUri}`
              );
              // If the editor's current model URI does not match the fileName, log a warning for debugging
              if (modelUri && !modelUri.includes(fileName)) {
                console.warn(
                  `[CodeEditor] Model URI mismatch: model=${modelUri} vs fileName=${fileName}`
                );
              }
              if (onContentChange) {
                if (lastSentContentRef.current !== content) {
                  if (contentDebounceRef.current)
                    clearTimeout(contentDebounceRef.current);
                  contentDebounceRef.current = setTimeout(() => {
                    lastSentContentRef.current = content;
                    onContentChange(fileName, content);
                    contentDebounceRef.current = null;
                  }, 60);
                }
              }
            } catch (err) {
              // ignore
            }
          };

          yTextObserverRef.current = yObserver;
          ytext.observe(yObserver);

          // Immediately inform parent of the current content (so files state is populated for this filename)
          try {
            const initial = ytext.toString();
            console.log(
              `[CodeEditor] initial content push for ${documentName} (${fileName}) len=${initial.length}`
            );
            if (onContentChange) onContentChange(fileName, initial);
          } catch (e) {
            // ignore
          }
        } catch (err) {
          // ignore
        }

        // UndoManager will be created when the Monaco binding is setup (see setupBinding)
        // (keeps undo manager origin-scoped to this client's binding for selective undo)
      });

      // Cleanup awareness listener and ytext observer if it was set
      const origCleanup = () => {
        if (
          onAwarenessChange &&
          providerRef.current &&
          providerRef.current.awareness
        ) {
          try {
            providerRef.current.awareness.off("change", onAwarenessChange);
          } catch (err) {
            // ignore
          }
        }

        try {
          const ytext = ydocRef.current?.getText("content");
          if (ytext && yTextObserverRef.current) {
            try {
              ytext.unobserve(yTextObserverRef.current);
            } catch (e) {}
            yTextObserverRef.current = null;
          }
        } catch (e) {
          // ignore
        }

        // Cleanup undo manager
        try {
          undoManagerRef.current = null;
        } catch (e) {
          // ignore
        }

        // Clear any pending content debounce timer
        try {
          if (contentDebounceRef.current) {
            clearTimeout(contentDebounceRef.current as any);
            contentDebounceRef.current = null;
          }
        } catch (e) {
          // ignore
        }
      };

      // Attach cleanup to the outer cleanup via isCleanedUp flag and returned cleanup below
      // (origCleanup will be called in the outer return)
    });

    return () => {
      isCleanedUp = true;
      try {
        // Run any provider-specific cleanup (awareness handlers)
        if (typeof origCleanup === "function") origCleanup();
      } catch (err) {
        // ignore
      }
      if (bindingRef.current) {
        try {
          bindingRef.current.destroy();
        } catch (e) {}
        bindingRef.current = null;
      }
      if (providerRef.current) {
        try {
          providerRef.current.destroy();
        } catch (e) {}
        providerRef.current = null;
      }
      if (ydocRef.current) {
        try {
          ydocRef.current.destroy();
        } catch (e) {}
        ydocRef.current = null;
      }
    };
  }, [fileName, isMounted, setupBinding]);

  // Awareness: update local presence fields (name, color, id, teacher flag)
  useEffect(() => {
    const awareness = providerRef.current?.awareness;
    if (awareness) {
      try {
        awareness.setLocalStateField("user", {
          name: userName,
          color: userColorRef.current,
          clientID: clientId ?? userIdRef.current,
          isTeacher,
        });
      } catch (err) {
        // ignore
      }
    }
  }, [userName, isTeacher, clientId]);

  // Snapshot request/apply handlers: respond to global snapshot requests and apply updates
  useEffect(() => {
    if (typeof window === "undefined") return;

    const uint8ToBase64 = (u8) => {
      let CHUNK_SIZE = 0x8000;
      let index = 0;
      let result = "";
      while (index < u8.length) {
        const chunk = u8.subarray(
          index,
          Math.min(index + CHUNK_SIZE, u8.length)
        );
        result += String.fromCharCode.apply(null, chunk as any);
        index += CHUNK_SIZE;
      }
      return btoa(result);
    };

    const base64ToUint8 = (base64) => {
      const str = atob(base64);
      const u8 = new Uint8Array(str.length);
      for (let i = 0; i < str.length; i++) {
        u8[i] = str.charCodeAt(i);
      }
      return u8;
    };

    const handleSnapshotRequest = (e: any) => {
      try {
        const requestedRoom = e?.detail?.roomName; // optional
        const myRoom = `document-${fileName}`;
        if (requestedRoom && requestedRoom !== myRoom) return;
        const ydoc = ydocRef.current;
        if (!ydoc) return;
        const encoded = Y.encodeStateAsUpdate(ydoc);
        const updateBase64 = uint8ToBase64(encoded as Uint8Array);
        const ytext = ydoc.getText("content");
        const textContent = ytext ? ytext.toString() : "";
        window.dispatchEvent(
          new CustomEvent("snapshot:response", {
            detail: {
              roomName: myRoom,
              updateBase64,
              textContent,
            },
          })
        );
      } catch (err) {
        console.warn("snapshot:request handler failed", err);
      }
    };

    const handleSnapshotApply = (e: any) => {
      try {
        const { roomName, updateBase64 } = e?.detail || {};
        const myRoom = `document-${fileName}`;
        if (roomName && roomName !== myRoom) return;
        if (!updateBase64) return;
        const u8 = base64ToUint8(updateBase64);
        const ydoc = ydocRef.current;
        if (!ydoc) return;
        Y.applyUpdate(ydoc, u8);
        console.log(`[CodeEditor] applied snapshot to ${myRoom}`);
      } catch (err) {
        console.error("snapshot:apply failed", err);
      }
    };

    window.addEventListener("snapshot:request", handleSnapshotRequest as any);
    window.addEventListener("snapshot:apply", handleSnapshotApply as any);

    return () => {
      window.removeEventListener(
        "snapshot:request",
        handleSnapshotRequest as any
      );
      window.removeEventListener("snapshot:apply", handleSnapshotApply as any);
    };
  }, [fileName]);

  // Ghost mentor preview/apply handlers (global events)
  useEffect(() => {
    if (typeof window === "undefined") return;

    const clearGhostDecoration = () => {
      try {
        if (editorRef.current) {
          ghostDecorationIdsRef.current = editorRef.current.deltaDecorations(
            ghostDecorationIdsRef.current,
            []
          );
        }
        currentGhostRef.current = null;
      } catch (e) {
        // ignore
      }
    };

    const showGhostDecoration = (ghost: any) => {
      try {
        if (!editorRef.current || !monacoRef.current) return;
        const monaco = monacoRef.current;
        const { range } = ghost || {};
        if (!range) return;
        const decRange = new monaco.Range(
          range.startLineNumber,
          range.startColumn,
          range.endLineNumber,
          range.endColumn
        );
        const decoration = {
          range: decRange,
          options: {
            inlineClassName: "ghost-mentor-text",
            hoverMessage: {
              value: "Ghost mentor suggestion – click 'Apply' to accept.",
            },
          },
        };
        ghostDecorationIdsRef.current = editorRef.current.deltaDecorations(
          ghostDecorationIdsRef.current,
          [decoration]
        );
        currentGhostRef.current = ghost;
      } catch (e) {
        // ignore
      }
    };

    const handlePreview = (e: any) => {
      try {
        const detail = e?.detail || {};
        const { fileName: targetFile } = detail;
        if (targetFile && targetFile !== fileName) return;
        showGhostDecoration(detail);
      } catch (err) {
        // ignore
      }
    };

    const handleApply = (e: any) => {
      try {
        const detail = e?.detail || {};
        const { fileName: targetFile, range, text } = detail;
        if (targetFile && targetFile !== fileName) return;
        clearGhostDecoration();
        if (!editorRef.current || !monacoRef.current) return;
        const monRange = new monacoRef.current.Range(
          range.startLineNumber,
          range.startColumn,
          range.endLineNumber,
          range.endColumn
        );
        editorRef.current.executeEdits("ghost-mentor", [
          { range: monRange, text: text || "", forceMoveMarkers: true },
        ]);
      } catch (err) {
        console.error("ghost apply failed", err);
      }
    };

    const handleClear = () => clearGhostDecoration();

    window.addEventListener("ghost:suggestion:preview", handlePreview);
    window.addEventListener("ghost:suggestion:apply", handleApply);
    window.addEventListener("ghost:clear", handleClear);

    return () => {
      window.removeEventListener("ghost:suggestion:preview", handlePreview);
      window.removeEventListener("ghost:suggestion:apply", handleApply);
      window.removeEventListener("ghost:clear", handleClear);
    };
  }, [fileName]);
  // Scroll Sync Logic for Students
  useEffect(() => {
    if (!editorRef.current || typeof window === "undefined" || isTeacher)
      return;

    const handleScrollSync = (event: CustomEvent) => {
      const { scrollTop, scrollLeft } = event.detail;
      const editor = editorRef.current;
      if (editor) {
        const scrollableElement = editor
          .getContainerDomNode()
          .querySelector(".monaco-scrollable-element");
        if (scrollableElement) {
          (scrollableElement as HTMLElement).scrollTop = scrollTop;
          (scrollableElement as HTMLElement).scrollLeft = scrollLeft;
        }
      }
    };

    window.addEventListener(
      "scroll:sync" as any,
      handleScrollSync as EventListener
    );
    return () => {
      window.removeEventListener(
        "scroll:sync" as any,
        handleScrollSync as EventListener
      );
    };
  }, [isTeacher]);

  // Rest of your functions (handleUndo, handleEditorDidMount, etc.)
  const handleUndo = useCallback((e: KeyboardEvent) => {
    // Ctrl+Z => undo only your recent local edits (via Yjs UndoManager)
    if (e.ctrlKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) {
        // Ctrl+Shift+Z => redo
        try {
          if (undoManagerRef.current) undoManagerRef.current.redo();
        } catch (err) {
          // fallback
        }
      } else {
        // Ctrl+Z => undo
        try {
          if (undoManagerRef.current) undoManagerRef.current.undo();
        } catch (err) {
          // fallback
        }
      }
    }

    // Ctrl+Y => redo (Windows)
    if (e.ctrlKey && e.key.toLowerCase() === "y") {
      e.preventDefault();
      try {
        if (undoManagerRef.current) undoManagerRef.current.redo();
      } catch (err) {
        // fallback
      }
    }
  }, []);

  const createOrGetModelForFile = (monaco: any, file: string, initial = "") => {
    try {
      const uri = monaco.Uri.parse(`inmemory://model/${file}`);
      let model = monaco.editor.getModel(uri);
      if (!model) {
        model = monaco.editor.createModel(initial, undefined, uri);
      }
      return model;
    } catch (err) {
      return null;
    }
  };

  const handleEditorDidMount = (editor: any, monaco: any) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    // Ensure editor uses a model unique to this file so bindings don't cross-talk
    try {
      const model = createOrGetModelForFile(
        monaco,
        fileName,
        initialContent || ""
      );
      if (model) editor.setModel(model);
    } catch (err) {
      // ignore
    }

    setTimeout(() => setupBinding(), 100);

    // Log local model changes to help debug whether Monaco edits reach Y.Text
    editor.onDidChangeModelContent(() => {
      try {
        const v = editor.getValue();
        const modelUri = editor.getModel()?.uri?.path;
        console.log(
          `[CodeEditor] local model changed len=${v.length} for ${fileName} (model=${modelUri})`
        );
        const ytext = ydocRef.current?.getText("content");
        console.log(`[CodeEditor] ytext len=${ytext?.length} for ${fileName}`);

        // If the Y.Monaco binding hasn't been established yet, forward local model changes
        // to the parent so they are not lost when switching files (debounced to avoid churn).
        if (onContentChange && !bindingRef.current) {
          if (lastSentContentRef.current !== v) {
            if (contentDebounceRef.current)
              clearTimeout(contentDebounceRef.current as any);
            contentDebounceRef.current = setTimeout(() => {
              lastSentContentRef.current = v;
              try {
                onContentChange(fileName, v);
              } catch (e) {
                // ignore
              }
              contentDebounceRef.current = null;
            }, 60);
          }
        }
      } catch (err) {
        // ignore
      }
    });

    monaco.editor.defineTheme("cursor-dark", {
      base: "vs-dark",
      inherit: true,
      rules: [],
      colors: {
        "editor.background": "#1e1e1e",
        "editor.foreground": "#cccccc",
      },
    });
    monaco.editor.setTheme("cursor-dark");
    editor.onKeyDown((e: any) => handleUndo(e.browserEvent));
  };

  if (!isMounted)
    return <div className="h-full w-full relative bg-[#1e1e1e]"></div>;

  return (
    <div className="h-full w-full relative">
      <Editor
        height="100%"
        language={language}
        theme="cursor-dark"
        onMount={handleEditorDidMount}
        options={{
          automaticLayout: true,
          fontSize: 14,
          readOnly: !canEdit,
          scrollBeyondLastLine: false,
        }}
      />
    </div>
  );
}
