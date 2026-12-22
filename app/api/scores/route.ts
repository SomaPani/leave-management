import { errorResponse } from "@/lib/api";
import { todayIso } from "@/lib/attendance";
import { currentActor } from "@/lib/auth";
import { Role } from "@/generated/prisma/enums";
import { requireActor } from "@/lib/rbac";
import { listOrgScoreDays, listOwnScoreDays } from "@/lib/score-service";

/**
 * GET /api/scores?y=2026&m=12 — a month of daily scores.
 *
 * A member gets their own days and there is no parameter that changes whose.
 * An admin gets every member of their organization; a SuperAdmin every
 * organization. `y` and `m` default to the current month.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const actor = requireActor(await currentActor());
    const params = new URL(request.url).searchParams;
    const today = todayIso();
    const year = params.has("y") ? Number(params.get("y")) : Number(today.slice(0, 4));
    const month = params.has("m") ? Number(params.get("m")) : Number(today.slice(5, 7));

    const result =
      actor.role === Role.MEMBER
        ? await listOwnScoreDays(actor, year, month)
        : await listOrgScoreDays(actor, year, month);
    return Response.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
