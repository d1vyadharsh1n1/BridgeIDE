"use client";

import React, { useEffect, useState, useRef } from "react";
import { Plus, CloudLightning, RefreshCw, Eye, X } from "lucide-react";
import { config } from "@/config/constants";

interface SnapshotMeta {
  id: string;
  roomName: string;
  label: string;
  timestamp: number;
  updateBase64: string;
  textContent?: string | null;
}

export default function SnapshotPanel({
  fileName,
  socket,
}: {
  fileName: string;
  socket?: any;
}) {
  const roomName = `document-${fileName}`;
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [isSaving, setIsSaving] = useState(false);
  const [autosave, setAutosave] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem("bridgeide-autosave");
      return v === "1";
    } catch (e) {
      return false;
    }
  });

  const autosaveRef = useRef<any>(null);
  const [showPreview, setShowPreview] = useState<boolean>(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // On file change, fetch snapshots and automatically apply the most recent one (if any)
    const loadAndApply = async () => {
      await fetchList(true);
      setSelectedIndex(0); // will be updated by fetchList
      setShowPreview(false);
    };
    loadAndApply();
  }, [fileName]);

  // Close preview when clicking outside
  useEffect(() => {
    function handleDocClick(e: MouseEvent) {
      if (
        showPreview &&
        panelRef.current &&
        !panelRef.current.contains(e.target as Node)
      ) {
        setShowPreview(false);
      }
    }
    document.addEventListener("mousedown", handleDocClick);
    return () => document.removeEventListener("mousedown", handleDocClick);
  }, [showPreview]);

  useEffect(() => {
    // Autosave interval (60s)
    if (autosave) {
      autosaveRef.current = setInterval(() => {
        takeSnapshot(true);
      }, 60 * 1000);
    } else {
      if (autosaveRef.current) {
        clearInterval(autosaveRef.current);
        autosaveRef.current = null;
      }
    }
    try {
      localStorage.setItem("bridgeide-autosave", autosave ? "1" : "0");
    } catch (e) {}
    return () => {
      if (autosaveRef.current) {
        clearInterval(autosaveRef.current);
        autosaveRef.current = null;
      }
    };
  }, [autosave, fileName]);

  const fetchList = async (applyLatest = false) => {
    try {
      const res = await fetch(
        `${config.apiUrl}/api/snapshots?roomName=${encodeURIComponent(
          roomName
        )}`
      );
      const data = await res.json();
      if (data && Array.isArray(data.snapshots)) {
        setSnapshots(data.snapshots);
        const idx = Math.max(0, data.snapshots.length - 1);
        setSelectedIndex(idx);
        if (applyLatest && data.snapshots.length > 0) {
          const latest = data.snapshots[idx];
          try {
            window.dispatchEvent(
              new CustomEvent("snapshot:apply", {
                detail: { roomName, updateBase64: latest.updateBase64 },
              })
            );
          } catch (e) {
            console.warn("Failed to auto-apply latest snapshot", e);
          }
        }
      }
    } catch (err) {
      console.warn("Failed to list snapshots", err);
    }
  };

  const takeSnapshot = async (quiet = false) => {
    try {
      setIsSaving(true);
      // Ask CodeEditor for a snapshot (it responds with snapshot:response event)
      const onResponse = (e: any) => {
        try {
          const d = e.detail;
          if (!d || d.roomName !== roomName) return;
          const payload = {
            roomName,
            label: `Snapshot ${new Date().toISOString()}`,
            updateBase64: d.updateBase64,
            textContent: d.textContent,
            timestamp: Date.now(),
          };
          // POST to server
          fetch(`${config.apiUrl}/api/snapshots`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          })
            .then((r) => r.json())
            .then((json) => {
              // refresh list
              fetchList();
            })
            .catch((err) => console.warn("failed to save snapshot", err))
            .finally(() => setIsSaving(false));
        } catch (err) {
          setIsSaving(false);
          console.warn("takeSnapshot failed", err);
        }
      };

      window.addEventListener("snapshot:response", onResponse as any);
      // request one
      window.dispatchEvent(
        new CustomEvent("snapshot:request", { detail: { roomName } })
      );

      // Fallback timeout
      setTimeout(() => {
        try {
          window.removeEventListener("snapshot:response", onResponse as any);
        } catch (e) {}
        setIsSaving(false);
      }, 10_000);
    } catch (err) {
      setIsSaving(false);
      console.warn("takeSnapshot failed", err);
    }
  };

  const applySnapshot = async () => {
    const snap = snapshots[selectedIndex];
    if (!snap) return;
    const confirmed = window.confirm(
      "Restore this snapshot to the live document? This will overwrite current content."
    );
    if (!confirmed) return;

    // Apply locally via window event
    window.dispatchEvent(
      new CustomEvent("snapshot:apply", {
        detail: { roomName, updateBase64: snap.updateBase64 },
      })
    );

    // Only persist to server if the snapshot was saved with persist=true
    try {
      // After restore, notify server to persist the yjs state so other clients can get it
      if (socket && socket.emit) {
        socket.emit("yjs:save", { roomName, updateBase64: snap.updateBase64 });
      }
      // refresh list after restore
      setTimeout(() => fetchList(false), 500);
    } catch (err) {
      console.warn("Failed to notify server of snapshot apply", err);
    }
  };

  const onSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSelectedIndex(Number(e.target.value));
    setShowPreview(true);
  };

  const selected = snapshots[selectedIndex];

  return (
    <div className="relative flex items-center gap-2">
      <button
        title="Take snapshot"
        onClick={() => takeSnapshot(false)}
        className="text-xs px-2 py-1 bg-[#2b6cb0] hover:bg-[#2d74c4] rounded text-white flex items-center gap-2"
      >
        <Plus size={12} />
        <span className="hidden sm:inline">Snapshot</span>
      </button>

      <label className="text-xs flex items-center gap-1">
        <input
          type="checkbox"
          checked={autosave}
          onChange={(e) => setAutosave(e.target.checked)}
        />
        <span className="ml-1">Autosave</span>
      </label>

      {snapshots.length > 0 ? (
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={0}
            max={Math.max(0, snapshots.length - 1)}
            value={selectedIndex}
            onChange={onSliderChange}
            className="w-48"
          />
          <div className="text-xs text-[#9ca3af] w-48 truncate">
            {selected
              ? `${selected.label} — ${new Date(
                  selected.timestamp
                ).toLocaleString()}`
              : "No snapshot selected"}
          </div>
          <button
            onClick={applySnapshot}
            title="Restore snapshot"
            className="text-xs px-2 py-1 bg-[#b91c1c] hover:bg-[#c11f1f] rounded text-white"
          >
            Restore
          </button>
          <button
            onClick={() => setShowPreview((s) => !s)}
            title={showPreview ? "Hide preview" : "Show preview"}
            className="text-xs px-2 py-1 ml-2 bg-[#374151] hover:bg-[#4b5563] rounded text-white flex items-center gap-1"
          >
            <Eye size={12} />
            <span className="hidden sm:inline">Preview</span>
          </button>
        </div>
      ) : (
        <div className="text-xs text-[#9ca3af]">No snapshots</div>
      )}

      {/* Preview popover (appears below the controls) */}
      {showPreview && (
        <div
          ref={panelRef}
          className="absolute top-full mt-2 right-0 w-[36rem] max-w-[90vw] bg-[#0f1720] text-[#e5e7eb] p-3 rounded shadow-lg z-50"
        >
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs text-[#9ca3af]">Preview</div>
            <button
              onClick={() => setShowPreview(false)}
              className="p-1 rounded hover:bg-[#111827]"
            >
              <X size={14} />
            </button>
          </div>
          <pre className="text-xs p-2 rounded max-h-64 overflow-auto bg-transparent">
            {selected?.textContent ?? "(no preview)"}
          </pre>
        </div>
      )}
    </div>
  );
}
