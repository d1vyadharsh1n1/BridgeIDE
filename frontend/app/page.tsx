"use client";

import { useState, useEffect } from "react";
import CodeEditor from "@/components/CodeEditor";
import FileTree from "@/components/FileTree";
import SharedTerminal from "@/components/SharedTerminal";
import SnapshotPanel from "../components/SnapshotPanel"; // snapshot/time-travel UI
import GhostPanel from "../components/GhostPanel"; // Ghost mentor panel

import {
  Play,
  Users,
  Loader2,
  UserPlus,
  UserMinus,
  Edit2,
  Check,
  X,
} from "lucide-react";
import { io } from "socket.io-client";
import { config } from "@/config/constants";

interface User {
  id: string;
  name: string;
  color: string;
  isTeacher?: boolean;
  canEdit?: boolean;
}

export default function Home() {
  const [currentFile, setCurrentFile] = useState<string>("main.js");
  const [files, setFiles] = useState<Record<string, string>>({
    "main.js": 'console.log("Hello, {BridgeIDE;}");',
    "package.json": '{\n  "name": "my-project",\n  "version": "1.0.0"\n}',
  });
  const [activeUsers, setActiveUsers] = useState<User[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [socket, setSocket] = useState<any>(null);
  const [mode, setMode] = useState<string | null>(null);
  const [userName, setUserName] = useState<string>("");
  const [isEditingName, setIsEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState("");
  const [isFollowing, setIsFollowing] = useState(false);
  const [followTargetId, setFollowTargetId] = useState<string | null>(null);
  const [isTeacher, setIsTeacher] = useState(false);
  // clientId (socket id) to pass into editor awareness
  const [clientId, setClientId] = useState<string | null>(null);

  useEffect(() => {
    // Generate or retrieve user name
    const storedName = localStorage.getItem("bridgeide-username");
    let finalName = storedName;
    if (!finalName) {
      finalName = `User-${Math.random().toString(36).substr(2, 5)}`;
      localStorage.setItem("bridgeide-username", finalName);
    }
    setUserName(finalName);
  }, []);

  useEffect(() => {
    if (!userName) return;

    const socketClient = io(config.socketUrl, {
      transports: ["websocket"],
    });

    socketClient.on("connect", () => {
      console.log("Connected to server");
      // Save client id for editor awareness
      setClientId(socketClient.id ?? null);
      // Send user info
      socketClient.emit("user:join", {
        name: userName,
        isTeacher: isTeacher,
      });
      // Ask server for current users list in case we missed broadcasts
      socketClient.emit("users:get");
    });

    socketClient.on("file:created", (data: any) => {
      setFiles((prev) => ({ ...prev, [data.name]: data.content || "" }));
    });

    socketClient.on("file:deleted", (data: any) => {
      setFiles((prev) => {
        const newFiles = { ...prev };
        delete newFiles[data.name];
        return newFiles;
      });
    });

    socketClient.on("file:renamed", (data: any) => {
      setFiles((prev) => {
        const newFiles = { ...prev };
        if (newFiles[data.oldName]) {
          newFiles[data.newName] = newFiles[data.oldName];
          delete newFiles[data.oldName];
        }
        return newFiles;
      });
    });

    socketClient.on("users:update", (users: User[]) => {
      console.log("[socket] users:update", users);
      setActiveUsers(users);
    });

    // Broadcast teacher scrolls to all clients (applies like shared screen)
    socketClient.on(
      "scroll:sync",
      (data: { scrollTop: number; scrollLeft: number; teacherId?: string }) => {
        // Only dispatch scroll updates when student is following the teacher and teacher matches followTarget
        if (
          typeof window !== "undefined" &&
          !isTeacher &&
          isFollowing &&
          (data.teacherId === undefined ||
            followTargetId === null ||
            data.teacherId === followTargetId)
        ) {
          window.dispatchEvent(
            new CustomEvent("scroll:sync", { detail: data })
          );
        }
      }
    );

    // When teacher opens a file, switch clients that are following the teacher to that file
    socketClient.on(
      "file:open",
      (data: { name: string; teacherId?: string; force?: boolean }) => {
        console.log("[socket] file:open", data);
        // Auto-switch if teacher forced it, or if the client is following that teacher
        if (
          !isTeacher &&
          (data.force === true ||
            (isFollowing &&
              (data.teacherId === undefined ||
                followTargetId === null ||
                data.teacherId === followTargetId)))
        ) {
          // don't pre-create empty file content here; CodeEditor will pull content from Yjs and call onContentChange
          setCurrentFile(data.name);
        }
      }
    );

    setSocket(socketClient);

    return () => {
      socketClient.disconnect();
    };
  }, [userName, isFollowing, followTargetId, isTeacher]);

  // Update user info when teacher status or name changes
  useEffect(() => {
    if (socket && userName) {
      socket.emit("user:update", { name: userName, isTeacher: isTeacher });
    }
  }, [isTeacher, socket, userName]);

  const handleRun = async () => {
    if (!currentFile || !files[currentFile]) return;

    setIsRunning(true);

    try {
      // Determine language from file extension
      const ext = currentFile.split(".").pop()?.toLowerCase();
      const langMap: Record<string, string> = {
        js: "javascript",
        ts: "typescript",
        py: "python",
        cpp: "cpp",
        c: "c",
      };
      const language = langMap[ext || ""] || "javascript";

      const response = await fetch(`${config.apiUrl}/api/execute`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          code: files[currentFile],
          language,
          fileName: currentFile,
        }),
      });

      const result = await response.json();

      if (result.success) {
        // The output will be displayed in the terminal (via SharedTerminal listener)
        console.log("Execution successful:", result.output);
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("execute:output", { detail: result.output || "" })
          );
        }
      } else {
        console.error("Execution error:", result.error);
        const msg = `Execution failed: ${result.error}\n\n${result.output}`;
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("execute:output", { detail: msg })
          );
        }
        alert(msg);
      }
    } catch (error: any) {
      console.error("Failed to execute code:", error);
      const msg = `Failed to execute code: ${error.message}`;
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("execute:output", { detail: msg })
        );
      }
      alert(msg);
    } finally {
      setIsRunning(false);
    }
  };

  const handleFileCreate = (name: string) => {
    setFiles({ ...files, [name]: "" });
    setCurrentFile(name);
    socket?.emit("file:create", { name, content: "" });
  };

  const handleFileDelete = (name: string) => {
    const newFiles = { ...files };
    delete newFiles[name];
    setFiles(newFiles);
    if (currentFile === name) {
      setCurrentFile(Object.keys(newFiles)[0] || "");
    }
    socket?.emit("file:delete", { name });
  };

  const handleToggleFollow = () => {
    if (isFollowing) {
      setIsFollowing(false);
      setFollowTargetId(null);
    } else {
      // Find a teacher to follow, or the first user
      const teacher = activeUsers.find((u) => u.isTeacher);
      const target = teacher || activeUsers[0];
      if (target && target.id !== socket?.id) {
        setIsFollowing(true);
        setFollowTargetId(target.id);
        socket?.emit("follow:start", { targetId: target.id });
      }
    }
  };

  const handleToggleTeacher = () => {
    const newTeacherStatus = !isTeacher;
    setIsTeacher(newTeacherStatus);
    socket?.emit("user:update", { isTeacher: newTeacherStatus });
  };

  // When teacher changes currentFile, broadcast to others
  useEffect(() => {
    if (socket && isTeacher && currentFile) {
      socket.emit("file:open", { name: currentFile });
    }
    // only emit when teacher or currentFile changes
  }, [currentFile, isTeacher, socket]);

  const handleToggleUserEdit = (userId: string, allow: boolean) => {
    if (!socket) return;
    socket.emit("user:toggle-permission", { userId, canEdit: allow });
  };

  const currentUser = socket
    ? activeUsers.find((u) => u.id === socket.id)
    : undefined;
  const currentUserCanEdit = currentUser ? currentUser.canEdit !== false : true;

  const handleStartEditName = () => {
    setEditNameValue(userName);
    setIsEditingName(true);
  };

  const handleSaveName = () => {
    if (editNameValue.trim() && editNameValue.trim() !== userName) {
      const newName = editNameValue.trim();
      setUserName(newName);
      localStorage.setItem("bridgeide-username", newName);
      // Update user info on server
      socket?.emit("user:update", { name: newName });
    }
    setIsEditingName(false);
  };

  const handleCancelEditName = () => {
    setIsEditingName(false);
    setEditNameValue("");
  };

  if (!mode) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#0f1720]">
        {/* Top-left logo when choosing a mode */}
        <div className="absolute top-4 left-4 text-white text-sm font-semibold">
          {'{BridgeIDE;}'}
        </div>
        <div className="bg-[#111827] p-8 rounded-lg shadow-lg w-full max-w-md text-center">
          <h2 className="text-2xl font-semibold text-white mb-4">
            Choose a mode
          </h2>
          <p className="text-sm text-[#9ca3af] mb-6">
            Select a workspace mode to start
          </p>
          <div className="space-y-3">
            <button
              onClick={() => setMode("hackathon")}
              className="w-full py-3 bg-[#064e3b] hover:bg-[#065f46] text-white rounded"
            >
              Hackathon Mode
            </button>
            <button
              onClick={() => setMode("interview")}
              className="w-full py-3 bg-[#0f172a] hover:bg-[#111827] text-white rounded"
            >
              Interview Mode
            </button>
            <button
              onClick={() => {
                setIsTeacher(true);
                setMode("teacher");
              }}
              className="w-full py-3 bg-[#1e40af] hover:bg-[#1e3a8a] text-white rounded"
            >
              Teacher Mode
            </button>
          </div>
          <p className="text-xs text-[#6b7280] mt-4">
            You can share the link with others to join.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen bg-[#1e1e1e] text-[#cccccc]">
      {/* Sidebar - File Tree */}
      <div className="w-64 border-r border-[#2d2d30] bg-[#181818] flex flex-col">
        <div className="p-3 border-b border-[#2d2d30]">
          <h1 className="text-lg font-semibold text-white mb-3">{'{BridgeIDE;}'}</h1>

          {/* User Info */}
          <div className="mb-3">
            <div className="flex items-center gap-2 mb-2">
              <div className="w-2 h-2 rounded-full bg-green-500"></div>
              {isEditingName ? (
                <div className="flex items-center gap-1 flex-1">
                  <input
                    type="text"
                    value={editNameValue}
                    onChange={(e) => setEditNameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleSaveName();
                      if (e.key === "Escape") handleCancelEditName();
                    }}
                    className="text-xs bg-[#2d2d30] text-[#cccccc] px-1 py-0.5 rounded flex-1 border border-[#3e3e42] focus:outline-none focus:border-[#094771]"
                    autoFocus
                    maxLength={20}
                  />
                  <button
                    onClick={handleSaveName}
                    className="text-xs p-0.5 text-green-500 hover:bg-[#2d2d30] rounded"
                    title="Save name"
                  >
                    <Check size={12} />
                  </button>
                  <button
                    onClick={handleCancelEditName}
                    className="text-xs p-0.5 text-red-500 hover:bg-[#2d2d30] rounded"
                    title="Cancel"
                  >
                    <X size={12} />
                  </button>
                </div>
              ) : (
                <>
                  <span className="text-xs text-[#858585] flex-1">
                    {userName}
                  </span>
                  <button
                    onClick={handleStartEditName}
                    className="text-xs p-0.5 text-[#858585] hover:text-[#cccccc] hover:bg-[#2d2d30] rounded"
                    title="Edit name"
                  >
                    <Edit2 size={12} />
                  </button>
                </>
              )}
            </div>
            <div className="flex gap-1">
              <button
                onClick={handleToggleTeacher}
                className={`text-xs px-2 py-1 rounded ${
                  isTeacher
                    ? "bg-[#094771] text-white"
                    : "bg-[#2d2d30] text-[#cccccc] hover:bg-[#3e3e42]"
                }`}
                title={isTeacher ? "You are the teacher" : "Become teacher"}
              >
                {isTeacher ? <UserPlus size={12} /> : <UserMinus size={12} />}
              </button>
              {!isTeacher && activeUsers.some((u) => u.isTeacher) && (
                <button
                  onClick={handleToggleFollow}
                  className={`text-xs px-2 py-1 rounded flex items-center gap-1 ${
                    isFollowing
                      ? "bg-[#094771] text-white"
                      : "bg-[#2d2d30] text-[#cccccc] hover:bg-[#3e3e42]"
                  }`}
                  title={isFollowing ? "Stop following" : "Follow teacher"}
                >
                  {isFollowing ? "Unfollow" : "Follow"}
                </button>
              )}
            </div>
            {isTeacher && typeof window !== "undefined" && (
              <div className="mt-2">
                <label className="text-xs text-[#9ca3af]">Share link</label>
                <div className="mt-1 flex gap-2">
                  <input
                    readOnly
                    value={
                      typeof window !== "undefined" ? window.location.href : ""
                    }
                    className="text-xs bg-[#2d2d30] text-[#cccccc] px-2 py-1 rounded flex-1 border border-[#3e3e42]"
                  />
                  <button
                    onClick={() =>
                      navigator.clipboard?.writeText(window.location.href)
                    }
                    className="text-xs px-2 py-1 bg-[#065f46] rounded text-white"
                  >
                    Copy
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Active Users */}
          <div className="flex items-center gap-2 text-xs text-[#858585]">
            <Users size={14} />
            <span>
              {activeUsers.length} user{activeUsers.length !== 1 ? "s" : ""}
            </span>
          </div>
          {activeUsers.length > 0 && (
            <div className="mt-2 space-y-1">
              {activeUsers.map((user) => (
                <div
                  key={user.id}
                  className="flex items-center gap-2 text-xs"
                  style={{ color: user.color }}
                >
                  <div
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: user.color }}
                  ></div>
                  <span className="truncate flex-1">
                    {user.name}
                    {user.isTeacher && " 👨‍🏫"}
                  </span>
                  {/* Edit permission indicator and toggle (teacher only) */}
                  <div className="flex items-center gap-2">
                    {user.canEdit ? (
                      <span title="Can edit" className="text-green-400 text-xs">
                        ✎
                      </span>
                    ) : (
                      <span title="Read-only" className="text-red-400 text-xs">
                        🔒
                      </span>
                    )}
                    {isTeacher && user.id !== socket?.id && (
                      <button
                        onClick={() =>
                          handleToggleUserEdit(user.id, !user.canEdit)
                        }
                        className="p-0.5 rounded hover:bg-[#2d2d30]"
                        title={user.canEdit ? "Revoke edit" : "Allow edit"}
                      >
                        <Edit2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <FileTree
          files={files}
          currentFile={currentFile}
          onFileSelect={setCurrentFile}
          onFileCreate={handleFileCreate}
          onFileDelete={handleFileDelete}
        />
      </div>

      {/* Main Editor Area */}
      <div className="flex-1 flex flex-col">
        {/* Toolbar */}
        <div className="h-10 border-b border-[#2d2d30] bg-[#1e1e1e] flex items-center justify-between px-4">
          <div className="flex items-center gap-3">
            <span className="text-sm text-[#858585] font-medium">
              {currentFile}
            </span>
            {isFollowing && (
              <span className="text-xs text-[#4ec9b0]">
                Following teacher...
              </span>
            )}

            {/* Snapshot/time-travel controls (manual + optional autosave; preview mode) */}
            <SnapshotPanel fileName={currentFile} socket={socket} />
          </div>
          <button
            onClick={handleRun}
            disabled={isRunning}
            className="flex items-center gap-2 px-3 py-1 bg-[#0e639c] hover:bg-[#1177bb] disabled:bg-[#3e3e42] disabled:cursor-not-allowed text-white rounded text-sm font-medium transition-colors"
          >
            {isRunning ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Play size={14} />
            )}
            {isRunning ? "Running..." : "Run"}
          </button>
        </div>

        {/* Editor + Ghost panel */}
        <div className="flex-1 flex overflow-hidden">
          <div className="flex-1">
            <CodeEditor
              fileName={currentFile}
              initialContent={files[currentFile] || ""}
              onContentChange={(name, content) => {
                console.log(
                  `[page] onContentChange received for name=${name} len=${content.length} currentFile=${currentFile}`
                );
                // Use the filename provided by the editor to avoid cross-file overwrites
                setFiles((prevFiles) => ({
                  ...prevFiles,
                  [name]: content,
                }));
              }}
              userName={userName}
              clientId={clientId ?? undefined}
              isTeacher={isTeacher}
              isFollowing={isFollowing}
              canEdit={currentUserCanEdit}
              onScrollChange={(scrollTop, scrollLeft) => {
                if (isTeacher) {
                  socket?.emit("scroll:update", { scrollTop, scrollLeft });
                }
              }}
            />
          </div>

          <div className="w-80 border-l border-[#2d2d30] bg-[#111827]">
            <GhostPanel
              fileName={currentFile}
              fileContent={files[currentFile] || ""}
            />
          </div>
        </div>

        {/* Terminal */}
        <div className="h-64 border-t border-[#2d2d30] bg-[#1e1e1e]">
          <SharedTerminal />
        </div>
      </div>
    </div>
  );
}
