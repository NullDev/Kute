import type { FastifyInstance } from "fastify";
import { createRateLimit, sourceKey } from "../util/rateLimit";
import { clientLeft, clientSeen, isClientId } from "../util/onlineClients";
import { countFirstStart } from "../util/playerStats";

// ========================= //
// = Copyright (c) NullDev = //
// =  All rights reserved  = //
// ========================= //

const MAX_BODY_BYTES = 256;

export async function onlineRoutes(app: FastifyInstance): Promise<void> {
    const limit = createRateLimit("online", 30, 60 * 1000, "Rate limit exceeded. Max 30 requests per minute.");

    app.post("/online", { bodyLimit: MAX_BODY_BYTES, logLevel: "warn" }, async(req, reply) => {
        await limit(req, reply);
        if (reply.statusCode === 429) return reply;
        if (req.headers.origin !== undefined) return reply.code(403).send({ ok: false });

        const { id, first, leave } = (req.body ?? {}) as Record<string, unknown>;
        if (!isClientId(id)) return reply.code(400).send({ ok: false });
        if (leave === true){
            clientLeft(id);
            return { ok: true };
        }
        const source = sourceKey(req.ip);
        if (!clientSeen(id, source)) return reply.code(429).send({ ok: false });
        return first === true && countFirstStart(source) ? { ok: true, counted: true } : { ok: true };
    });
}
