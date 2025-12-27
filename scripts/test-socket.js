import { io } from "socket.io-client";

const socket = io("http://localhost:3002", { transports: ["websocket"] });

socket.on("connect", () => {
  console.log("connected", socket.id);
  socket.emit("user:join", { name: "test-client" });
  socket.emit("users:get");
});

socket.on("users:update", (users) => {
  console.log("users:update", users);
  socket.close();
});

socket.on("connect_error", (err) => {
  console.error("connect_error", err);
});
