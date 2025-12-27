"use client";

import { useState } from "react";
import { config } from "@/config/constants";

interface GhostPanelProps {
  fileName: string;
  fileContent: string;
}

export default function GhostPanel({ fileName, fileContent }: GhostPanelProps) {
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [suggestion, setSuggestion] = useState<any | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const requestSuggestion = async () => {
    setLoading(true);
    setSuggestion(null);
    setStatus(null);
    try {
      const res = await fetch(`${config.apiUrl}/api/ghost-mentor`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: fileContent,
          filePath: fileName,
          errorMessage: errorMessage,
        }),
      });

      if (!res.ok) {
        setStatus("Request failed");
        setLoading(false);
        return;
      }

      const json = await res.json();
      setSuggestion(json);
      // Preview in editor
      window.dispatchEvent(
        new CustomEvent("ghost:suggestion:preview", {
          detail: { ...json, fileName },
        })
      );
      setStatus("Suggestion ready");
    } catch (err: any) {
      console.error("ghost mentor request failed", err);
      setStatus("Error requesting suggestion");
    } finally {
      setLoading(false);
    }
  };

  const applySuggestion = () => {
    if (!suggestion) return;
    window.dispatchEvent(
      new CustomEvent("ghost:suggestion:apply", {
        detail: { ...suggestion, fileName },
      })
    );
    setStatus("Applied suggestion");
    // Clear local preview state
    setSuggestion(null);
    window.dispatchEvent(new CustomEvent("ghost:clear"));
  };

  const clearSuggestion = () => {
    setSuggestion(null);
    setStatus(null);
    window.dispatchEvent(new CustomEvent("ghost:clear"));
  };

  return (
    <div className="h-full p-3 flex flex-col text-sm text-[#cbd5e1]">
      <div className="flex items-center justify-between mb-2">
        <div className="text-xs text-[#9ca3af]">Ghost Mentor</div>
        <div className="text-xs text-[#9ca3af]">{fileName}</div>
      </div>

      <div className="flex gap-2 mb-2">
        <input
          className="flex-1 text-xs bg-[#0f1720] border border-[#2d2d30] px-2 py-1 rounded text-[#cbd5e1]"
          placeholder="Optional: error message or prompt"
          value={errorMessage}
          onChange={(e) => setErrorMessage(e.target.value)}
        />
        <button
          onClick={requestSuggestion}
          disabled={loading}
          className="text-xs px-2 py-1 rounded bg-[#065f46] hover:bg-[#0a6b4f]"
        >
          {loading ? "Thinking…" : "Ask"}
        </button>
      </div>

      <div className="flex-1 overflow-auto mb-2">
        {suggestion ? (
          <div className="rounded bg-[#111827] p-2 border border-[#2d2d30]">
            <div className="text-xs text-[#9ca3af] mb-1">Suggestion</div>
            <pre className="text-xs whitespace-pre-wrap break-words">
              {suggestion.text}
            </pre>
            <div className="text-xs text-[#6b7280] mt-2">
              Range: {JSON.stringify(suggestion.range)}
            </div>
          </div>
        ) : (
          <div className="text-xs text-[#6b7280]">
            No suggestion yet. Click "Ask" to request a ghost mentor suggestion
            for the current file.
          </div>
        )}
      </div>

      <div className="flex gap-2">
        <button
          onClick={applySuggestion}
          disabled={!suggestion}
          className="flex-1 text-xs px-2 py-1 rounded bg-[#0e639c] hover:bg-[#1177bb] disabled:opacity-60"
        >
          Apply
        </button>
        <button
          onClick={clearSuggestion}
          className="flex-1 text-xs px-2 py-1 rounded bg-[#2d2d30] hover:bg-[#3e3e42]"
        >
          Clear
        </button>
      </div>

      {status && <div className="text-xs text-[#9ca3af] mt-2">{status}</div>}
    </div>
  );
}
