import type { AdminCommand, Command } from '../../engine/index.ts';
import type { RoomView } from '../../server/rooms.ts';

export type { RoomView };
export interface ChatMsg {
  id: number;
  ts: number;
  seat: number;
  text: string;
}

const tokenKey = (code: string) => `hh:token:${code.toUpperCase()}`;
export const getToken = (code: string) => localStorage.getItem(tokenKey(code));
export const setToken = (code: string, token: string) => localStorage.setItem(tokenKey(code), token);
export const clearToken = (code: string) => localStorage.removeItem(tokenKey(code));

export async function call<T = any>(method: string, path: string, body?: unknown, code?: string): Promise<T> {
  const token = code ? getToken(code) : null;
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { 'x-seat-token': token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

export interface Family {
  enabled: boolean;
  hub: string;
  person: { id: number; name: string } | null;
}

export const api = {
  family: () => call<Family>('GET', '/api/family'),
  create: (name: string, playerName: string) => call<{ code: string; token: string }>('POST', '/api/rooms', { name, playerName }),
  join: (code: string, playerName: string, seat?: number) =>
    call<{ token: string; seat: number }>('POST', `/api/rooms/${code}/join`, { playerName, seat }),
  me: (code: string) => call<{ room: RoomView; me: RoomView['seats'][number] | null }>('GET', `/api/rooms/${code}`, undefined, code),
  start: (code: string) => call('POST', `/api/rooms/${code}/start`, {}, code),
  command: (code: string, command: Command | AdminCommand) => call('POST', `/api/rooms/${code}/command`, { command }, code),
  addBot: (code: string, level: string) => call<{ seat: number; name: string }>("POST", `/api/rooms/${code}/bots`, { level }, code),
  setRules: (code: string, rules: unknown) => call<{ rules: RoomView['rules'] }>('POST', `/api/rooms/${code}/rules`, { rules }, code),
  removeBot: (code: string, seat: number) => call("DELETE", `/api/rooms/${code}/bots/${seat}`, undefined, code),
  undo: (code: string, count = 1) => call('POST', `/api/rooms/${code}/undo`, { count }, code),
  chat: (code: string, text: string) => call('POST', `/api/rooms/${code}/chat`, { text }, code),
  importFile: (file: unknown) => call<{ code: string; token: string }>('POST', '/api/rooms/import', { file, seat: 0 }),
  exportUrl: (code: string) => `/api/rooms/${code}/export?token=${encodeURIComponent(getToken(code) ?? '')}`,
};
