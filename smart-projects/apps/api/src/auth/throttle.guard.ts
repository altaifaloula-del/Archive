import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/** Rate limits per API key (its prefix) for integrations, per client address for everyone else. */
@Injectable()
export class SpThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const a: string | undefined = req.headers?.authorization;
    const m = a && /^Bearer\s+(sp_[a-z0-9]{8})_/i.exec(a);
    return m ? `key:${m[1]}` : req.ip;
  }
}
