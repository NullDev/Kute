import { isDevelopment } from "./env";
import { connectionClosed, connectionOpened } from "./playerStats";

// ========================= //
// = Copyright (c) NullDev = //
// =  All rights reserved  = //
// ========================= //

const EXPIRY_MS = 150 * 1000;
const SWEEP_INTERVAL_MS = 30 * 1000;
const MAX_CLIENTS_PER_SOURCE = isDevelopment ? 400 : 4;
const CLIENT_ID = /^[0-9a-f]{32}$/;

type Client = { source: string; seen: number };

const clients = new Map<string, Client>();
const clientsPerSource = new Map<string, number>();

export function isClientId(value: unknown): value is string {
    return typeof value === "string" && CLIENT_ID.test(value);
}

export function clientSeen(id: string, source: string, now = Date.now()): boolean {
    const known = clients.get(id);
    if (known){
        known.seen = now;
        return true;
    }
    const held = clientsPerSource.get(source) ?? 0;
    if (held >= MAX_CLIENTS_PER_SOURCE) return false;
    clientsPerSource.set(source, held + 1);
    clients.set(id, { source, seen: now });
    connectionOpened();
    return true;
}

export function clientLeft(id: string): void {
    const client = clients.get(id);
    if (!client) return;
    clients.delete(id);
    connectionClosed();
    const left = (clientsPerSource.get(client.source) ?? 1) - 1;
    if (left <= 0) clientsPerSource.delete(client.source);
    else clientsPerSource.set(client.source, left);
}

export function dropSilentClients(now = Date.now()): void {
    for (const [id, client] of clients){
        if (now - client.seen > EXPIRY_MS) clientLeft(id);
    }
}

setInterval(() => dropSilentClients(), SWEEP_INTERVAL_MS).unref();
