import { EventEmitter } from 'node:events';

export interface LiveEvent {
  type: string;
  userId?: number;
  role?: 'ADM' | 'FM' | 'HWS' | 'DRV' | 'EMP' | string;
  data: any;
  timestamp: string;
}

class LiveEventManager extends EventEmitter {
  constructor() {
    super();
    // Allow large number of concurrent connected client listeners
    this.setMaxListeners(1000);
    // Bridge legacy / shuttle `emit('update', payload)` events directly into the SSE `live_event` stream
    this.on('update', (payload: any) => {
      if (!payload || typeof payload !== 'object') return;
      this.broadcast({
        type: String(payload.type || 'SHUTTLE_UPDATE'),
        data: payload,
      });
    });
  }

  broadcast(event: Omit<LiveEvent, 'timestamp'>): LiveEvent {
    const fullEvent: LiveEvent = {
      ...event,
      timestamp: new Date().toISOString(),
    };
    this.emit('live_event', fullEvent);
    return fullEvent;
  }
}

export const liveEvents = new LiveEventManager();
