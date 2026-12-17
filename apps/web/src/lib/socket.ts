import { io, type Socket } from "socket.io-client";

/**
 * Same-origin Socket.IO client.
 *
 * The connection is authenticated by the existing HttpOnly session cookie
 * (`th_session`), which the browser attaches same-origin — no token is ever
 * handled by JavaScript.
 */
export function createBoardSocket(): Socket {
  return io({
    path: "/socket.io",
    withCredentials: true,
    transports: ["websocket", "polling"],
  });
}
