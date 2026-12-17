import type { Server as HttpServer } from "node:http";
import { Server as SocketIOServer, type Socket } from "socket.io";
import {
  BoardJoinSchema,
  BoardLeaveSchema,
  SOCKET_EVENTS,
  boardRoomId,
  type BoardBroadcastEventName,
  type BoardJoinAck,
  type BoardRemovedPayload,
  type PresenceViewer,
  type SocketErrorPayload,
  type SocketEventPayloadMap,
  type SocketPayloadEventName,
} from "@cardsystem/shared";
import type { AppConfig } from "./config";
import { getBoardAccess } from "./access";
import { prisma } from "./db";
import { logger, describeError } from "./logger";
import { SESSION_COOKIE_NAME, parseCookieHeader } from "./auth/cookies";
import { resolveSession, touchSession } from "./auth/sessions";

/**
 * Socket.IO realtime layer.
 *
 * - Connections are authenticated with the existing Postgres-backed session
 *   cookie (`th_session`). The raw token is kept in socket memory only and is
 *   never logged; nothing PHI-bearing is logged either.
 * - A socket may join `board:<boardId>` only after board read access is
 *   verified (direct board membership or parent workspace membership).
 * - Board presence is tracked per user (deduplicated across tabs) with a
 *   display name and role only - never an email address.
 * - Mutating routes call `emitToBoard(...)` *after* the database write has
 *   committed, so clients never observe rolled-back state.
 */

interface SocketAuthData {
  userId?: string;
  sessionId?: string;
  sessionToken?: string;
}

interface BoardViewer {
  userId: string;
  name: string | null;
  role: PresenceViewer["role"];
  sockets: Set<string>;
}

let io: SocketIOServer | null = null;

/** Active sockets per user, so membership changes can kick cleanly. */
const socketsByUser = new Map<string, Set<string>>();

/** board:<boardId> -> userId -> viewer (with the sockets backing that viewer). */
const boardPresence = new Map<string, Map<string, BoardViewer>>();

export const boardRoom = boardRoomId;

function register(userId: string, socketId: string): void {
  const existing = socketsByUser.get(userId) ?? new Set<string>();
  existing.add(socketId);
  socketsByUser.set(userId, existing);
}

function unregister(userId: string, socketId: string): void {
  const existing = socketsByUser.get(userId);
  if (!existing) return;
  existing.delete(socketId);
  if (existing.size === 0) socketsByUser.delete(userId);
}

function authData(socket: Socket): SocketAuthData {
  return socket.data as SocketAuthData;
}

/** Current viewers of a board (deduplicated by user, sorted for stability). */
export function boardPresenceViewers(boardId: string): PresenceViewer[] {
  const viewers = boardPresence.get(boardId);
  if (!viewers) return [];
  return [...viewers.values()]
    .map((viewer) => ({ userId: viewer.userId, name: viewer.name, role: viewer.role }))
    .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
}

function broadcastPresence(boardId: string): void {
  emitToBoard(boardId, SOCKET_EVENTS.boardPresenceUpdated, {
    boardId,
    viewers: boardPresenceViewers(boardId),
  });
}

function addViewer(
  boardId: string,
  viewer: Omit<BoardViewer, "sockets">,
  socketId: string,
): void {
  const viewers = boardPresence.get(boardId) ?? new Map<string, BoardViewer>();
  const existing = viewers.get(viewer.userId);
  if (existing) {
    existing.sockets.add(socketId);
    existing.name = viewer.name;
    existing.role = viewer.role;
  } else {
    viewers.set(viewer.userId, { ...viewer, sockets: new Set([socketId]) });
  }
  boardPresence.set(boardId, viewers);
}

/** Drop a socket from a board's presence. Returns true when anything changed. */
function removeViewerSocket(boardId: string, socketId: string): boolean {
  const viewers = boardPresence.get(boardId);
  if (!viewers) return false;

  let changed = false;
  for (const [userId, viewer] of viewers) {
    if (viewer.sockets.delete(socketId)) {
      changed = true;
      if (viewer.sockets.size === 0) viewers.delete(userId);
    }
  }
  if (viewers.size === 0) boardPresence.delete(boardId);
  return changed;
}

async function validateSession(
  socket: Socket,
  config: AppConfig,
): Promise<{ userId: string; sessionId: string } | null> {
  const token = authData(socket).sessionToken;
  if (!token) return null;

  const resolution = await resolveSession(token, config.SESSION_IDLE_TIMEOUT_MINUTES);
  if (resolution.status !== "ok") return null;

  await touchSession(resolution.session.id);
  authData(socket).userId = resolution.user.id;
  authData(socket).sessionId = resolution.session.id;
  return { userId: resolution.user.id, sessionId: resolution.session.id };
}

function sendError(socket: Socket, payload: SocketErrorPayload, ack?: unknown): void {
  socket.emit(SOCKET_EVENTS.boardError, payload);
  if (typeof ack === "function") {
    (ack as (response: BoardJoinAck) => void)({ ok: false, error: payload.code });
  }
}

export function initRealtime(server: HttpServer, config: AppConfig): SocketIOServer {
  const server_io = new SocketIOServer(server, {
    path: "/socket.io",
    cors: {
      origin: config.corsOrigins.length > 0 ? config.corsOrigins : false,
      credentials: true,
    },
  });

  // Handshake authentication using the existing session cookie.
  server_io.use(async (socket, next) => {
    try {
      const cookies = parseCookieHeader(socket.handshake.headers.cookie);
      const token = cookies[SESSION_COOKIE_NAME];
      if (!token) {
        next(new Error("unauthenticated"));
        return;
      }

      const resolution = await resolveSession(token, config.SESSION_IDLE_TIMEOUT_MINUTES);
      if (resolution.status !== "ok") {
        next(new Error("unauthenticated"));
        return;
      }

      await touchSession(resolution.session.id);
      const data = authData(socket);
      data.sessionToken = token;
      data.userId = resolution.user.id;
      data.sessionId = resolution.session.id;
      next();
    } catch (err) {
      logger.warn("socket_handshake_failed", describeError(err));
      next(new Error("unauthenticated"));
    }
  });

  server_io.on("connection", (socket) => {
    const initial = authData(socket).userId;
    if (!initial) {
      socket.disconnect(true);
      return;
    }
    register(initial, socket.id);
    logger.debug("socket_connected", { socketId: socket.id, userId: initial });

    socket.on(SOCKET_EVENTS.boardJoin, async (payload: unknown, ack?: unknown) => {
      try {
        const session = await validateSession(socket, config);
        if (!session) {
          sendError(
            socket,
            { code: "session_expired", message: "Session expired or idle too long." },
            ack,
          );
          socket.disconnect(true);
          return;
        }

        const parsed = BoardJoinSchema.safeParse(payload);
        if (!parsed.success) {
          sendError(socket, { code: "invalid_payload", message: "Invalid board id." }, ack);
          return;
        }

        const boardId = parsed.data.boardId;
        const access = await getBoardAccess(session.userId, boardId);
        if (access.status === "not_found") {
          sendError(socket, { code: "board_not_found", message: "Board not found." }, ack);
          return;
        }
        if (access.status === "forbidden") {
          logger.debug("socket_join_denied", { socketId: socket.id, boardId });
          sendError(socket, { code: "forbidden", message: "No access to this board." }, ack);
          return;
        }

        const user = await prisma.user.findUnique({
          where: { id: session.userId },
          select: { name: true },
        });

        await socket.join(boardRoom(boardId));
        addViewer(
          boardId,
          {
            userId: session.userId,
            name: user?.name ?? null,
            role: access.boardMembership?.role ?? access.workspaceMembership?.role ?? null,
          },
          socket.id,
        );
        logger.debug("socket_joined_board", { socketId: socket.id, boardId, userId: session.userId });

        broadcastPresence(boardId);
        if (typeof ack === "function") {
          (ack as (response: BoardJoinAck) => void)({
            ok: true,
            boardId,
            presence: boardPresenceViewers(boardId),
          });
        }
      } catch (err) {
        logger.warn("socket_join_error", describeError(err));
        sendError(socket, { code: "forbidden", message: "Unable to join board." }, ack);
      }
    });

    socket.on(SOCKET_EVENTS.boardLeave, (payload: unknown) => {
      const parsed = BoardLeaveSchema.safeParse(payload);
      if (!parsed.success) return;
      const boardId = parsed.data.boardId;
      void socket.leave(boardRoom(boardId));
      if (removeViewerSocket(boardId, socket.id)) broadcastPresence(boardId);
    });

    // NOTE: `socket.rooms` is already cleared by the time "disconnect" fires,
    // so board rooms must be read while the socket is still "disconnecting".
    socket.on("disconnecting", () => {
      for (const room of [...socket.rooms]) {
        if (typeof room !== "string" || !room.startsWith("board:")) continue;
        const boardId = room.slice("board:".length);
        if (removeViewerSocket(boardId, socket.id)) broadcastPresence(boardId);
      }
    });

    socket.on("disconnect", (reason) => {
      const userId = authData(socket).userId;
      if (userId) unregister(userId, socket.id);
      logger.debug("socket_disconnected", { socketId: socket.id, event: reason });
    });
  });

  io = server_io;
  return server_io;
}

/** Broadcast a committed board mutation to everyone in the board room. */
export function emitToBoard<E extends BoardBroadcastEventName>(
  boardId: string,
  event: E,
  payload: SocketEventPayloadMap[E],
): void {
  if (!io) return;
  io.to(boardRoom(boardId)).emit(event, payload);
}

/**
 * Deliver an event to every socket of one user (e.g. a mention notification).
 * Used for user-targeted events that must not be broadcast to a board room.
 */
export function emitToUser<E extends SocketPayloadEventName>(
  userId: string,
  event: E,
  payload: SocketEventPayloadMap[E],
): void {
  if (!io) return;
  const socketIds = socketsByUser.get(userId);
  if (!socketIds) return;
  for (const socketId of socketIds) {
    io.sockets.sockets.get(socketId)?.emit(event, payload);
  }
}

/**
 * Remove a user from a board room (their sockets stay connected so they can
 * keep using other boards). Used when board access is revoked.
 */
export function kickUserFromBoard(
  boardId: string,
  userId: string,
  reason: BoardRemovedPayload["reason"] = "member_removed",
): void {
  const viewers = boardPresence.get(boardId);
  const viewer = viewers?.get(userId);
  const socketIds = viewer ? [...viewer.sockets] : [];

  for (const socketId of socketIds) {
    const socket = io?.sockets.sockets.get(socketId);
    if (!socket) continue;
    socket.emit(SOCKET_EVENTS.boardRemoved, { boardId, reason });
    void socket.leave(boardRoom(boardId));
    viewer?.sockets.delete(socketId);
  }

  if (viewers) {
    viewers.delete(userId);
    if (viewers.size === 0) boardPresence.delete(boardId);
  }
  broadcastPresence(boardId);
}

/** Disconnect every socket in a board room (e.g. the board was deleted). */
export function kickBoardRoom(boardId: string): void {
  io?.in(boardRoom(boardId)).disconnectSockets(true);
  boardPresence.delete(boardId);
}

/** Disconnect every socket belonging to a user (e.g. session revoked). */
export function kickUser(userId: string): void {
  for (const [boardId, viewers] of [...boardPresence]) {
    if (viewers.delete(userId)) {
      if (viewers.size === 0) boardPresence.delete(boardId);
      broadcastPresence(boardId);
    }
  }

  const socketIds = socketsByUser.get(userId);
  if (!io || !socketIds) return;
  for (const socketId of socketIds) {
    io.sockets.sockets.get(socketId)?.disconnect(true);
  }
  socketsByUser.delete(userId);
}

/** Test/introspection helper. */
export function realtimeServer(): SocketIOServer | null {
  return io;
}
