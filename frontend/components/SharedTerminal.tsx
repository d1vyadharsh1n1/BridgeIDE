"use client";

import { useEffect, useRef, useState } from "react";
import { config } from "@/config/constants";

export default function SharedTerminal() {
  const terminalRef = useRef<HTMLDivElement>(null);
  const terminalInstanceRef = useRef<any>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const fitAddonRef = useRef<any>(null);
  const isInitializedRef = useRef(false);
  const execHandlerRef = useRef<any>(null);
  const execBufferRef = useRef<string[]>([]);
  const [isMounted, setIsMounted] = useState(false);

  useEffect(() => {
    setIsMounted(true);
  }, []);

  useEffect(() => {
    if (!isMounted || !terminalRef.current || typeof window === "undefined")
      return;
    if (isInitializedRef.current) return; // Prevent double initialization

    let Terminal: any;
    let FitAddon: any;
    let AttachAddon: any;
    let terminal: any = null;
    let fitAddon: any = null;
    let socket: WebSocket | null = null;
    let initTerminal: any = null;
    let handleResize: any = null;

    // Register a global execute output handler early so outputs are captured even
    // if the terminal isn't initialized yet.
    const globalExecHandler = (e: any) => {
      try {
        const payload = e?.detail ?? "";
        if (!terminalInstanceRef.current) {
          execBufferRef.current.push(String(payload));
          return;
        }
        const lines = ("" + payload).split("\n");
        lines.forEach((line: string) =>
          terminalInstanceRef.current?.writeln(line)
        );
      } catch (err) {
        try {
          terminalInstanceRef.current?.writeln(String(e?.detail ?? ""));
        } catch (e) {}
      }
    };
    execHandlerRef.current = globalExecHandler;
    window.addEventListener("execute:output", execHandlerRef.current);

    // Dynamically import xterm only on client side to avoid SSR issues
    Promise.all([
      import("xterm").then((mod) => {
        Terminal = mod.Terminal;
      }),
      import("xterm-addon-fit").then((mod) => {
        FitAddon = mod.FitAddon;
      }),
      import("xterm-addon-attach").then((mod) => {
        AttachAddon = mod.AttachAddon;
      }),
      import("xterm/css/xterm.css"),
    ]).then(() => {
      if (!terminalRef.current || isInitializedRef.current) return;

      // Wait for container to have dimensions
      initTerminal = () => {
        if (!terminalRef.current || isInitializedRef.current) return;

        const container = terminalRef.current;
        const rect = container.getBoundingClientRect();

        // Only initialize if container has dimensions
        if (rect.width === 0 || rect.height === 0) {
          requestAnimationFrame(initTerminal);
          return;
        }

        // Initialize terminal
        terminal = new Terminal({
          theme: {
            background: "#0d1117",
            foreground: "#c9d1d9",
            cursor: "#58a6ff",
            black: "#0d1117",
            red: "#f85149",
            green: "#3fb950",
            yellow: "#d29922",
            blue: "#58a6ff",
            magenta: "#bc8cff",
            cyan: "#39c5cf",
            white: "#b1bac4",
          },
          fontSize: 14,
          fontFamily: 'Consolas, "Courier New", monospace',
          cursorBlink: true,
        });

        fitAddon = new FitAddon();
        terminal.loadAddon(fitAddon);
        terminal.open(container);

        terminalInstanceRef.current = terminal;
        fitAddonRef.current = fitAddon;
        isInitializedRef.current = true;

        // Flush any execution outputs that arrived before the terminal was ready
        try {
          if (execBufferRef.current && execBufferRef.current.length > 0) {
            execBufferRef.current.forEach((msg) => {
              const lines = ("" + msg).split("\n");
              lines.forEach((ln) => terminalInstanceRef.current?.writeln(ln));
            });
            execBufferRef.current = [];
          }
        } catch (e) {
          // ignore
        }

        // Use requestAnimationFrame to ensure terminal is fully opened before fitting
        requestAnimationFrame(() => {
          try {
            if (fitAddon && terminal) {
              fitAddon.fit();
            }
          } catch (error) {
            console.error("Error fitting terminal:", error);
          }
        });

        // Connect to terminal WebSocket
        socket = new WebSocket(config.terminalWsUrl);
        socketRef.current = socket;

        socket.onopen = () => {
          if (terminal && socket) {
            terminal.writeln("Connected to shared terminal...");
            const attachAddon = new AttachAddon(socket);
            terminal.loadAddon(attachAddon);
          }
        };

        // Listen for program execution output from the page and display it in the terminal
        // Execution handler is registered globally earlier (execHandlerRef.current)
        // and will buffer outputs until the terminal is initialized.

        socket.onerror = (error) => {
          if (terminal) {
            terminal.writeln(
              "\r\n\x1b[31mError connecting to terminal server\x1b[0m"
            );
          }
          console.error("Terminal WebSocket error:", error);
        };

        socket.onclose = () => {
          if (terminal) {
            terminal.writeln("\r\n\x1b[33mTerminal connection closed\x1b[0m");
          }
        };

        // Close initTerminal function
      };

      // Schedule the initial call to initTerminal now that everything is set up
      requestAnimationFrame(initTerminal);
    });

    // Handle window resize
    handleResize = () => {
      if (fitAddonRef.current) {
        try {
          fitAddonRef.current.fit();
        } catch (error) {
          // Silently ignore resize errors if terminal is not ready
        }
      }
    };

    window.addEventListener("resize", handleResize);
    return () => {
      isInitializedRef.current = false;
      try {
        if (execHandlerRef.current) {
          window.removeEventListener("execute:output", execHandlerRef.current);
          execHandlerRef.current = null;
        }
      } catch (e) {}
      try {
        if (handleResize) {
          window.removeEventListener("resize", handleResize);
        }
      } catch (e) {}
      if (socket) {
        try {
          socket.close();
        } catch (e) {}
      }
      try {
        if (terminal) terminal.dispose();
      } catch (e) {}
      try {
        if (terminalInstanceRef.current) {
          terminalInstanceRef.current.dispose();
          terminalInstanceRef.current = null;
        }
      } catch (e) {}
      fitAddonRef.current = null;
      socketRef.current = null;
    };
  }, [isMounted]);

  if (!isMounted) {
    return <div className="h-full w-full bg-[#0d1117] p-2"></div>;
  }

  return (
    <div className="h-full w-full bg-[#0d1117] p-2">
      <div className="h-full w-full" ref={terminalRef} />
    </div>
  );
}
