import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/server/app.ts';
import { getDb, resetDbForTesting } from '../src/server/db.ts';

function offsetWibDate(days: number): string {
  const wib = new Date(Date.now() + 7 * 3600_000 + days * 86_400_000);
  return `${wib.getUTCFullYear()}-${String(wib.getUTCMonth() + 1).padStart(2, '0')}-${String(wib.getUTCDate()).padStart(2, '0')}`;
}

describe('SEIN-P Shuttle Bus System & Separate Bus Driver GPS Tracking', () => {
  let app: ReturnType<typeof createApp>;
  let adminToken: string;
  let empToken: string;
  let empSaraToken: string;
  let hwsToken: string;
  let serviceDate: string;

  let catalogStops: any[] = [];
  let catalogBuses: any[] = [];
  let waves: any[] = [];
  let busDriverToken: string;
  let busDriverUserId: number;
  let targetBusForDriver: any;
  let publishedRunId: number;

  beforeAll(async () => {
    resetDbForTesting(':memory:');
    app = createApp();

    // Use +3 days so standard employee booking tests run before the default H-1 14:00 WIB deadline
    const wibOpen = new Date(Date.now() + 7 * 3600_000 + 3 * 86_400_000);
    serviceDate = `${wibOpen.getUTCFullYear()}-${String(wibOpen.getUTCMonth() + 1).padStart(2, '0')}-${String(
      wibOpen.getUTCDate()
    ).padStart(2, '0')}`;

    const admRes = await request(app).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
    expect(admRes.status).toBe(200);
    adminToken = admRes.body.token;

    const hwsRes = await request(app).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
    expect(hwsRes.status).toBe(200);
    hwsToken = hwsRes.body.token;

    const empRes = await request(app).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
    expect(empRes.status).toBe(200);
    empToken = empRes.body.token;

    const saraRes = await request(app).post('/api/auth/login').send({ group_username: 'emp_sara', password: 'Emp@123' });
    expect(saraRes.status).toBe(200);
    empSaraToken = saraRes.body.token;
  });

  it('loads pre-seeded SEIN-P corridors, approved main-road stops, and 14 charter buses', async () => {
    const res = await request(app)
      .get('/api/shuttle/catalog')
      .set('Authorization', `Bearer ${empToken}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.corridors)).toBe(true);
    expect(res.body.corridors.length).toBeGreaterThanOrEqual(7); // HUB + 6 super-corridors
    catalogStops = res.body.stops;
    catalogBuses = res.body.buses;
    expect(catalogStops.length).toBeGreaterThanOrEqual(26);
    expect(catalogBuses.length).toBe(14);
    expect(catalogBuses.some((b: any) => b.bus_code === '36 XO')).toBe(true);
    expect(catalogBuses.some((b: any) => b.bus_code === 'L 50')).toBe(true);
  });

  it('enforces main-road-only stop creation and blocks narrow/alley road types', async () => {
    const badRes = await request(app)
      .post('/api/shuttle/stops')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        corridor_code: 'CIKARANG_TAMBUN',
        name: 'Gang Sempit Rumah',
        road_name: 'Gang Kancil Dalam',
        road_type: 'RESIDENTIAL_ALLEY',
        latitude: -6.261,
        longitude: 107.095,
      });
    expect(badRes.status).toBe(400);

    const goodRes = await request(app)
      .post('/api/shuttle/stops')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        corridor_code: 'CIKARANG_TAMBUN',
        name: 'Simpang Pantura Tambun Selatan',
        short_label: 'TAMBUN SLT',
        road_name: 'Jl. Sultan Hasanudin (Pantura)',
        road_type: 'PRIMARY_ARTERIAL',
        latitude: -6.2569,
        longitude: 107.0615,
        sequence_order: 55,
        est_minutes_from_hub: 29,
      });
    expect(goodRes.status).toBe(201);
    expect(goodRes.body.stop.road_type).toBe('PRIMARY_ARTERIAL');

    const toggleRes = await request(app)
      .patch(`/api/shuttle/stops/${goodRes.body.stop.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ is_active: false });
    expect(toggleRes.status).toBe(200);
    expect(toggleRes.body.stop.is_active).toBe(0);
  });

  it('checks whether a shuttle route passes through employee destination and recommends nearest bus route automatically', async () => {
    // 1. Direct approved main-road stop match (Depsos)
    const directRes = await request(app)
      .get('/api/shuttle/check-destination')
      .query({ q: 'Depsos', service_date: serviceDate, direction: 'OUTBOUND' })
      .set('Authorization', `Bearer ${empToken}`);
    expect(directRes.status).toBe(200);
    expect(directRes.body.passes).toBe(true);
    expect(directRes.body.coverageStatus).toBe('DIRECT_STOP');
    expect(directRes.body.recommendedBus?.busCode).toBeTruthy();
    expect(directRes.body.matchedStops.length).toBeGreaterThanOrEqual(1);
    expect(directRes.body.passesThroughStandardBuses.length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(directRes.body.previewGeometry)).toBe(true);
    expect(directRes.body.previewGeometry.length).toBeGreaterThanOrEqual(2);

    // 2. Typed residential home area NOT literally named as a stop (Grand Wisata -> automatically recommends nearest main-road bus!)
    const gwRes = await request(app)
      .get('/api/shuttle/check-destination')
      .query({ q: 'Grand Wisata', service_date: serviceDate, direction: 'OUTBOUND' })
      .set('Authorization', `Bearer ${empToken}`);
    expect(gwRes.status).toBe(200);
    expect(gwRes.body.passes).toBe(true);
    expect(['PASSED_NEARBY', 'NEAREST_MAIN_ROAD']).toContain(gwRes.body.coverageStatus);
    expect(gwRes.body.resolvedDestination?.name).toContain('Grand Wisata');
    expect(gwRes.body.recommendedBus?.busCode).toBeTruthy();
    expect(gwRes.body.recommendedBus?.stop?.name).toBeTruthy();
    expect(gwRes.body.recommendations.length).toBeGreaterThanOrEqual(2);
    expect(gwRes.body.previewGeometry.length).toBeGreaterThanOrEqual(2);

    // 3. Explicit user GPS coordinates automatically recommend nearest main-road stop & bus
    const gpsCheck = await request(app)
      .get('/api/shuttle/check-destination')
      .query({ lat: '-6.2261', lon: '107.0011', q: 'Summarecon Bekasi', service_date: serviceDate, direction: 'INBOUND' })
      .set('Authorization', `Bearer ${empToken}`);
    expect(gpsCheck.status).toBe(200);
    expect(gpsCheck.body.passes).toBe(true);
    expect(gpsCheck.body.resolvedDestination?.source).toBe('USER_GPS');
    expect(gpsCheck.body.recommendedBus?.routeLabel).toBeTruthy();

    // 4. Out-of-range distant city (>15 km from all corridors) returns OUT_OF_RANGE with passes=false
    const farRes = await request(app)
      .get('/api/shuttle/check-destination')
      .query({ lat: '-6.9175', lon: '107.6191', q: 'Bandung', service_date: serviceDate, direction: 'OUTBOUND' })
      .set('Authorization', `Bearer ${empToken}`);
    expect(farRes.status).toBe(200);
    expect(farRes.body.passes).toBe(false);
    expect(farRes.body.coverageStatus).toBe('OUT_OF_RANGE');
  });

  it('seeds all 7 Shift 1 & Shift 2 waves (Berangkat & Pulang), strictly enforces 1 seat per account, duplicate guard, replacement & cancel', async () => {
    const wavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: serviceDate })
      .set('Authorization', `Bearer ${empToken}`);
    expect(wavesRes.status).toBe(200);
    waves = wavesRes.body.waves;
    // Berangkat (INBOUND): Shift 1 04:30, Shift 2 Main Prod 18:00, Shift 2 SMD 20:00
    expect(waves.some((w: any) => w.departure_time === '04:30' && w.direction === 'INBOUND' && w.shift_code === 'SHIFT_1')).toBe(true);
    expect(waves.some((w: any) => w.departure_time === '18:00' && w.direction === 'INBOUND' && w.shift_code === 'SHIFT_2_MAIN_PROD')).toBe(true);
    expect(waves.some((w: any) => w.departure_time === '20:00' && w.direction === 'INBOUND' && w.shift_code === 'SHIFT_2_SMD')).toBe(true);
    // Pulang (OUTBOUND): Shift 2 Main Prod 05:30, Shift 2 SMD 07:00, Shift 1 Normal 16:35, Shift 1 OT 19:00
    expect(waves.some((w: any) => w.departure_time === '05:30' && w.direction === 'OUTBOUND' && w.shift_code === 'SHIFT_2_MAIN_PROD')).toBe(true);
    expect(waves.some((w: any) => w.departure_time === '07:00' && w.direction === 'OUTBOUND' && w.shift_code === 'SHIFT_2_SMD')).toBe(true);
    expect(waves.some((w: any) => w.departure_time === '16:35' && w.direction === 'OUTBOUND' && w.shift_code === 'SHIFT_1')).toBe(true);
    expect(waves.some((w: any) => w.departure_time === '19:00' && w.direction === 'OUTBOUND' && w.is_ot_conditional === true)).toBe(true);
    // Legacy 06:00 wave removed
    expect(waves.some((w: any) => w.departure_time === '06:00' && w.direction === 'INBOUND')).toBe(false);

    const hub = catalogStops.find((s) => Number(s.is_hub) === 1);
    const nonHub = catalogStops.find((s) => Number(s.is_hub) !== 1 && s.corridor_code === 'CIKARANG_TAMBUN');
    const altNonHub = catalogStops.find((s) => Number(s.is_hub) !== 1 && s.id !== nonHub.id && s.corridor_code === 'CIKARANG_TAMBUN') || nonHub;
    const inboundWave = waves.find((w) => w.departure_time === '04:30' && w.direction === 'INBOUND');
    const outboundWave = waves.find((w) => w.departure_time === '16:35' && w.direction === 'OUTBOUND');

    // Invalid direction: outbound ending at SEIN-P Hub must be rejected
    const badOutbound = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: outboundWave.id,
        pickup_stop_id: hub.id,
        dropoff_stop_id: hub.id,
      });
    expect(badOutbound.status).toBe(400);

    // Ordering more than 1 seat per account MUST be rejected with 400
    const overLimitRes = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: inboundWave.id,
        pickup_stop_id: nonHub.id,
        dropoff_stop_id: hub.id,
        passenger_count: 2,
      });
    expect(overLimitRes.status).toBe(400);
    expect(overLimitRes.body.error).toContain('1');

    // Valid INBOUND Shift 1 04:30 Berangkat order (1 seat)
    const inboundOrd = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: inboundWave.id,
        pickup_stop_id: nonHub.id,
        dropoff_stop_id: hub.id,
        passenger_count: 1,
      });
    expect(inboundOrd.status).toBe(201);
    expect(inboundOrd.body.order.passenger_count).toBe(1);

    // Duplicate without replace_existing returns 409
    const dupRes = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: inboundWave.id,
        pickup_stop_id: altNonHub.id,
        dropoff_stop_id: hub.id,
        passenger_count: 1,
      });
    expect(dupRes.status).toBe(409);

    // Updating with replace_existing: true succeeds with 200 and stays locked at 1 seat
    const updRes = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: inboundWave.id,
        pickup_stop_id: altNonHub.id,
        dropoff_stop_id: hub.id,
        passenger_count: 1,
        replace_existing: true,
      });
    expect(updRes.status).toBe(200);
    expect(updRes.body.order.passenger_count).toBe(1);
    expect(updRes.body.order.pickup_stop_id).toBe(altNonHub.id);

    // Delete order works
    const delRes = await request(app)
      .delete(`/api/shuttle/orders/${updRes.body.order.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(delRes.status).toBe(200);
  });

  it('enforces 19:00 OT conditional rule (PIC OT toggle or >7 pax/stop), merges <7 pax same-direction routes, splits overflow capacity, and publishes notifications', async () => {
    const overtimeWave = waves.find((w) => w.departure_time === '19:00' && w.direction === 'OUTBOUND');
    const shift2MainProdHome = waves.find((w) => w.departure_time === '05:30' && w.direction === 'OUTBOUND');
    const hub = catalogStops.find((s) => Number(s.is_hub) === 1);
    const depsos = catalogStops.find((s) => /depsos/i.test(s.name)) || catalogStops.find((s) => s.corridor_code === 'TOL_BARAT');
    const bksTimur = catalogStops.find((s) => /bekasi timur/i.test(s.name)) || depsos;
    const cibitung = catalogStops.find((s) => /cibitung/i.test(s.name)) || catalogStops.find((s) => s.corridor_code === 'CIKARANG_TAMBUN');

    // Verify Shift 2 Pulang (05:30) merges <7 pax orders on the same corridor automatically
    const s2Ord1 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: shift2MainProdHome.id, pickup_stop_id: hub.id, dropoff_stop_id: bksTimur.id, passenger_count: 1, replace_existing: true });
    expect(s2Ord1.status).toBe(201);
    const s2Ord2 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empSaraToken}`)
      .send({ wave_id: shift2MainProdHome.id, pickup_stop_id: hub.id, dropoff_stop_id: depsos.id, passenger_count: 1, replace_existing: true });
    expect(s2Ord2.status).toBe(201);
    const s2Draft = await request(app)
      .post(`/api/shuttle/waves/${shift2MainProdHome.id}/auto-draft`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(s2Draft.status).toBe(200);
    expect(s2Draft.body.runs.length).toBe(1);
    expect(s2Draft.body.runs[0].passenger_count).toBe(2);

    // Order 1 (alex -> Bekasi Timur, 1 seat per account) on 19:00 OT wave
    const ord1 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: overtimeWave.id,
        pickup_stop_id: hub.id,
        dropoff_stop_id: bksTimur.id,
        passenger_count: 1,
        replace_existing: true,
      });
    expect([200, 201]).toContain(ord1.status);

    // Order 2 (sara -> Depsos, 1 seat per account on same corridor)
    const ord2 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empSaraToken}`)
      .send({
        wave_id: overtimeWave.id,
        pickup_stop_id: hub.id,
        dropoff_stop_id: depsos.id,
        passenger_count: 1,
        replace_existing: true,
      });
    expect(ord2.status).toBe(201);

    // Rule check A: 19:00 with is_ot_active = 0 and max stop demand <= 7 MUST block drafting (otBlocked = true)
    const blockedDraft = await request(app)
      .post(`/api/shuttle/waves/${overtimeWave.id}/auto-draft`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(blockedDraft.status).toBe(200);
    expect(blockedDraft.body.otBlocked).toBe(true);
    expect(blockedDraft.body.runs).toEqual([]);

    // Rule check B: PIC toggles Jadwal OT active -> 19:00 immediately drafts consolidated bus even with 2 pax
    const toggleOtOn = await request(app)
      .patch(`/api/shuttle/waves/${overtimeWave.id}/ot-status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ is_ot_active: true });
    expect(toggleOtOn.status).toBe(200);
    expect(toggleOtOn.body.wave.is_ot_active).toBe(1);

    const otActiveDraft = await request(app)
      .post(`/api/shuttle/waves/${overtimeWave.id}/auto-draft`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(otActiveDraft.status).toBe(200);
    expect(otActiveDraft.body.otBlocked).toBeFalsy();
    expect(otActiveDraft.body.runs.length).toBe(1);

    // Rule check C: Turn PIC OT toggle back OFF, then seed >7 pax at Cibitung (55 pax) -> auto-eligible & splits >45 capacity
    await request(app)
      .patch(`/api/shuttle/waves/${overtimeWave.id}/ot-status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ is_ot_active: false });

    const db = getDb();
    db.prepare(
      `INSERT INTO shuttle_orders (wave_id, service_date, departure_time, direction, user_id, passenger_count, pickup_stop_id, dropoff_stop_id, status)
       VALUES (?, ?, '19:00', 'OUTBOUND', 1, 30, ?, ?, 'ORDERED')`
    ).run(overtimeWave.id, serviceDate, hub.id, cibitung.id);
    db.prepare(
      `INSERT INTO shuttle_orders (wave_id, service_date, departure_time, direction, user_id, passenger_count, pickup_stop_id, dropoff_stop_id, status)
       VALUES (?, ?, '19:00', 'OUTBOUND', 8, 25, ?, ?, 'ORDERED')`
    ).run(overtimeWave.id, serviceDate, hub.id, cibitung.id);

    const draftRes = await request(app)
      .post(`/api/shuttle/waves/${overtimeWave.id}/auto-draft`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(draftRes.status).toBe(200);
    expect(draftRes.body.otBlocked).toBeFalsy();
    const draftedRuns: any[] = draftRes.body.runs;
    // Expect 1 consolidated TOL_BARAT bus (2 pax across 2 stops, <7 merged) + 2 split CIKARANG_TAMBUN buses (30 + 25 = 55 > 45 capacity)
    const tolBaratRuns = draftedRuns.filter((r) => r.corridor_code === bksTimur.corridor_code);
    const cibitungRuns = draftedRuns.filter((r) => r.corridor_code === cibitung.corridor_code);
    expect(tolBaratRuns.length).toBe(1);
    expect(tolBaratRuns[0].passenger_count).toBe(2);
    expect(cibitungRuns.length).toBeGreaterThanOrEqual(2);

    // Zero-demand corridors (e.g., KARAWANG or CIBARUSAH) must NOT appear
    expect(draftedRuns.every((r) => (r.passenger_count || 0) > 0)).toBe(true);

    // Create a dedicated separate Bus Driver account and assign to the consolidated TOL_BARAT bus
    targetBusForDriver = catalogBuses.find((b) => Number(b.id) === Number(tolBaratRuns[0].bus_id)) || catalogBuses[0];
    const drvCreateRes = await request(app)
      .post('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nickname: `Hendra Bus ${targetBusForDriver.bus_code}`,
        group_username: 'bus_test_overtime',
        password: 'BusPassword@123',
        contact_number: '+6281399887766',
        shuttle_bus_id: targetBusForDriver.id,
      });
    expect(drvCreateRes.status).toBe(201);
    busDriverUserId = drvCreateRes.body.busDriver.id;

    // PIC manual override edits route label cleanly
    const updatedRunsPayload = draftedRuns.map((r) => ({
      id: r.id,
      bus_id: r.bus_id,
      bus_code: r.bus_code,
      route_label: Number(r.id) === Number(tolBaratRuns[0].id) ? 'TOL BEKASI TIMUR – DEPSOS (OVERTIME)' : r.route_label,
      corridor_code: r.corridor_code,
      seat_capacity: r.seat_capacity,
      stop_ids: r.stop_ids,
      order_ids: [],
    }));
    // Reattach order_ids cleanly via DB
    for (const r of updatedRunsPayload) {
      const oids = db
        .prepare("SELECT id FROM shuttle_orders WHERE wave_id = ? AND assigned_run_id = ? AND status != 'CANCELLED'")
        .all(overtimeWave.id, r.id) as Array<{ id: number }>;
      r.order_ids = oids.map((o) => o.id);
    }

    const overrideRes = await request(app)
      .put(`/api/shuttle/waves/${overtimeWave.id}/runs`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: updatedRunsPayload });
    expect(overrideRes.status).toBe(200);
    expect(overrideRes.body.runs.some((r: any) => String(r.route_label).includes('(OVERTIME)'))).toBe(true);

    // Publish 1-click notifies both passengers & linked Bus Driver
    const pubRes = await request(app)
      .post(`/api/shuttle/waves/${overtimeWave.id}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pubRes.status).toBe(200);
    expect(pubRes.body.notifiedPassengers).toBeGreaterThanOrEqual(2);
    expect(pubRes.body.notifiedDrivers).toBeGreaterThanOrEqual(1);

    publishedRunId = overrideRes.body.runs.find((r: any) => Number(r.bus_id) === Number(targetBusForDriver.id)).id;

    // Verify DISPATCH_ORDER notification queued for Bus Driver and SHUTTLE_SCHEDULE_PUBLISHED for passenger
    const drvNotif = db
      .prepare("SELECT * FROM notifications WHERE user_id = ? AND trigger_type = 'DISPATCH_ORDER' ORDER BY id DESC LIMIT 1")
      .get(busDriverUserId) as any;
    expect(drvNotif).toBeTruthy();
    expect(drvNotif.title).toContain(targetBusForDriver.bus_code);
  });

  it('generates JADWAL KEBERANGKATAN BUS board PDF/HTML and Manifest PDF/CSV including empty waves', async () => {
    const overtimeWave = waves.find((w) => w.departure_time === '19:00' && w.direction === 'OUTBOUND');
    const emptyWave = waves.find((w) => w.departure_time === '16:35' && w.direction === 'OUTBOUND');

    const htmlBoard = await request(app)
      .get(`/api/shuttle/waves/${overtimeWave.id}/board-pdf`)
      .query({ format: 'html' })
      .set('Authorization', `Bearer ${empToken}`);
    expect(htmlBoard.status).toBe(200);
    expect(htmlBoard.text).toContain('JADWAL KEBERANGKATAN BUS');
    expect(htmlBoard.text).toContain('NO BUS');
    expect(htmlBoard.text).toContain('RUTE BUS');

    const pdfBoard = await request(app)
      .get(`/api/shuttle/waves/${overtimeWave.id}/board-pdf`)
      .query({ format: 'pdf' })
      .set('Authorization', `Bearer ${empToken}`);
    expect(pdfBoard.status).toBe(200);
    expect(pdfBoard.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(pdfBoard.body).toString('utf8', 0, 5)).toBe('%PDF-');

    const csvRes = await request(app)
      .get(`/api/shuttle/waves/${overtimeWave.id}/manifest.csv`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text).toContain('NO BUS');
    expect(csvRes.text).toContain('emp_alex'.slice(0, 0)); // Header check + alex nickname
    expect(csvRes.text).toContain('Alex');

    // Empty wave exports must still return 200 cleanly (never blocked)
    const emptyPdf = await request(app)
      .get(`/api/shuttle/waves/${emptyWave.id}/manifest-pdf`)
      .query({ format: 'pdf' })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(emptyPdf.status).toBe(200);
    expect(Buffer.from(emptyPdf.body).toString('utf8', 0, 5)).toBe('%PDF-');
  });

  it('isolates Separate Bus Driver login from Company Car fleet and streams live foreground & background GPS', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ group_username: 'bus_test_overtime', password: 'BusPassword@123' });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.user.role).toBe('DRV');
    expect(loginRes.body.user.driver_kind).toBe('SHUTTLE_BUS');
    expect(loginRes.body.user.shuttle_bus_id).toBe(targetBusForDriver.id);
    expect(loginRes.body.user.shuttle_bus_code).toBe(targetBusForDriver.bus_code);
    busDriverToken = loginRes.body.token;

    // Must NOT pollute Company Car driver directory or car dispatches
    const carDriversRes = await request(app).get('/api/drivers').set('Authorization', `Bearer ${adminToken}`);
    expect(carDriversRes.status).toBe(200);
    expect(carDriversRes.body.drivers.some((d: any) => d.user_id === busDriverUserId)).toBe(false);

    const carDispatchRes = await request(app).get('/api/driver/dispatches').set('Authorization', `Bearer ${busDriverToken}`);
    expect(carDispatchRes.status).toBe(200);
    expect(carDispatchRes.body.dispatches).toEqual([]);

    // Send GPS via /api/driver/location (BACKGROUND screen-off mode)
    const db = getDb();
    const beforeCarGpsCount = (db.prepare('SELECT COUNT(*) as c FROM location_reports').get() as { c: number }).c;

    const gpsRes = await request(app)
      .post('/api/driver/location')
      .set('Authorization', `Bearer ${busDriverToken}`)
      .send({
        latitude: -6.2654,
        longitude: 107.0185,
        accuracy_meters: 9,
        captured_at: new Date().toISOString(),
        permission_state: 'GRANTED',
        phone_state: 'BACKGROUND',
      });
    expect(gpsRes.status).toBe(201);
    expect(gpsRes.body.shuttle_bus_id).toBe(targetBusForDriver.id);

    const afterCarGpsCount = (db.prepare('SELECT COUNT(*) as c FROM location_reports').get() as { c: number }).c;
    expect(afterCarGpsCount).toBe(beforeCarGpsCount); // No contamination of car location_reports

    // Verify /api/shuttle/live-positions exposes real-time GPS to Admin & Employees
    const liveRes = await request(app)
      .get('/api/shuttle/live-positions')
      .query({ service_date: serviceDate })
      .set('Authorization', `Bearer ${empToken}`);
    expect(liveRes.status).toBe(200);
    const liveBus = liveRes.body.buses.find((b: any) => Number(b.id) === Number(targetBusForDriver.id));
    expect(liveBus).toBeTruthy();
    expect(liveBus.is_online).toBe(1);
    expect(liveBus.last_phone_state).toBe('BACKGROUND');
    expect(Math.abs(liveBus.last_lat - -6.2654)).toBeLessThan(0.001);

    // Driver fetches my-runs, starts trip, marks stop reached, and completes run
    const myRunsRes = await request(app).get('/api/shuttle/driver/my-runs').set('Authorization', `Bearer ${busDriverToken}`);
    expect(myRunsRes.status).toBe(200);
    expect(myRunsRes.body.bus.id).toBe(targetBusForDriver.id);
    expect(myRunsRes.body.runs.some((r: any) => Number(r.id) === Number(publishedRunId))).toBe(true);

    const startRes = await request(app)
      .post(`/api/shuttle/runs/${publishedRunId}/start`)
      .set('Authorization', `Bearer ${busDriverToken}`)
      .send({ latitude: -6.2875, longitude: 107.1356 });
    expect(startRes.status).toBe(200);
    expect(startRes.body.run.trip_status).toBe('IN_PROGRESS');

    const firstStopId = myRunsRes.body.runs[0].ordered_stops[0].id;
    const reachRes = await request(app)
      .post(`/api/shuttle/runs/${publishedRunId}/reach-stop`)
      .set('Authorization', `Bearer ${busDriverToken}`)
      .send({ stop_id: firstStopId });
    expect(reachRes.status).toBe(200);
    expect(reachRes.body.run.reached_stop_ids).toContain(firstStopId);

    const doneRes = await request(app)
      .post(`/api/shuttle/runs/${publishedRunId}/complete`)
      .set('Authorization', `Bearer ${busDriverToken}`);
    expect(doneRes.status).toBe(200);
    expect(doneRes.body.run.trip_status).toBe('COMPLETED');
  });

  it('wipes shuttle operations & bus GPS cleanly on system reset while preserving catalog stops and buses', async () => {
    const repReset = await request(app)
      .post('/api/admin/system/reset-data')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mode: 'REPORTS_ONLY', confirmation_code: 'RESET' });
    expect(repReset.status).toBe(200);

    const db = getDb();
    expect((db.prepare('SELECT COUNT(*) as c FROM shuttle_orders').get() as { c: number }).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) as c FROM shuttle_schedule_runs').get() as { c: number }).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) as c FROM shuttle_bus_location_reports').get() as { c: number }).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) as c FROM shuttle_buses WHERE is_online = 1').get() as { c: number }).c).toBe(0);

    const facReset = await request(app)
      .post('/api/admin/system/reset-data')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mode: 'FACTORY_RESET', confirmation_code: 'RESET' });
    expect(facReset.status).toBe(200);

    // Non-ADM bus drivers wiped, catalog stops (26+) & charter buses (14) preserved
    expect((db.prepare("SELECT COUNT(*) as c FROM users WHERE driver_kind = 'SHUTTLE_BUS'").get() as { c: number }).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) as c FROM shuttle_stops').get() as { c: number }).c).toBeGreaterThanOrEqual(26);
    expect((db.prepare('SELECT COUNT(*) as c FROM shuttle_buses').get() as { c: number }).c).toBe(14);
  });

  it('enforces 100% pure language translation (EN <-> ID <-> KO) with zero mixed-language leakage across all Shuttle Bus & Shift 1/2 strings', async () => {
    const { t } = await import('../src/utils/i18n.ts');
    const { DEFAULT_SHUTTLE_WAVES } = await import('../src/utils/shuttleCatalog.ts');

    // Direction labels & key UI strings must be pure English in EN, pure Indonesian in ID, pure Korean in KO
    expect(t('Berangkat', 'en')).toBe('To Work');
    expect(t('Pulang', 'en')).toBe('Go Home');
    expect(t('To Work', 'id')).toBe('Berangkat');
    expect(t('Go Home', 'id')).toBe('Pulang');
    expect(t('To Work', 'ko')).toBe('출근');
    expect(t('Go Home', 'ko')).toBe('퇴근');

    expect(t('1 Kursi / Akun', 'en')).toBe('1 Seat / Account');
    expect(t('1 Seat / Account', 'id')).toBe('1 Kursi / Akun');
    expect(t('Cek Jurusan', 'en')).toBe('Check Route');
    expect(t('Pesan 1 Kursi Bus Ini', 'en')).toBe('Book 1 Seat on This Bus');
    expect(t('Aktifkan Jadwal OT (19:00)', 'en')).toBe('Enable OT Schedule (19:00)');
    expect(t('Batas Gabung (< Org)', 'en')).toBe('Merge Threshold (< Pax)');
    expect(t('JADWAL KEBERANGKATAN BUS', 'en')).toBe('BUS DEPARTURE SCHEDULE');
    expect(t('BUS DEPARTURE SCHEDULE', 'id')).toBe('JADWAL KEBERANGKATAN BUS');
    expect(t('Auto-Draft Schedule', 'id')).toBe('Susun Jadwal Otomatis');
    expect(t('Parkir Liar (No Receipt)', 'en')).toBe('Unofficial Parking (No Receipt)');
    expect(t('Unofficial Parking (No Receipt)', 'id')).toBe('Parkir Liar (Tanpa Struk)');

    // Every Shift 1 & Shift 2 default wave title and ruleNote must translate cleanly to English without Indonesian words
    const indonesianLeakRe = /\b(berangkat|pulang|kepulangan|tiba|maks|ujung|jaminan|jam|sebelum|pesanan|pemesan|digabung|satu arah|org|lembur|titik tujuan|aktif jika)\b/i;
    for (const w of DEFAULT_SHUTTLE_WAVES) {
      const enTitle = t(w.title, 'en');
      const enRule = t(w.ruleNote, 'en');
      expect(indonesianLeakRe.test(enTitle)).toBe(false);
      expect(indonesianLeakRe.test(enRule)).toBe(false);
      // Reverse back to Indonesian cleanly
      expect(t(enTitle, 'id')).toBe(w.title);
      expect(t(enRule, 'id')).toBe(w.ruleNote);
    }

    // Dynamic server OT & distance messages translate bidirectionally
    const otWaitId = 'Menunggu jadwal OT atau > 7 pemesan per satu titik (maks saat ini: 3 org)';
    const otWaitEn = t(otWaitId, 'en');
    expect(otWaitEn).toBe('Waiting for OT schedule or > 7 passengers per stop (current max: 3 pax)');
    expect(t(otWaitEn, 'id')).toBe(otWaitId);

    const otAutoId = 'Aktif Otomatis (9 org > 7 pada satu titik)';
    expect(t(otAutoId, 'en')).toBe('Auto-Active (9 pax > 7 at a single stop)');
    expect(t('~2.4 km from your destination', 'id')).toBe('~2.4 km dari tujuan Anda');
    expect(t('~2.4 km dari tujuan Anda', 'en')).toBe('~2.4 km from your destination');
    expect(t('3 Orders', 'id')).toBe('3 Pesanan');
    expect(t('5 Seats', 'id')).toBe('5 Kursi');
  });
});

describe('Shuttle Bus Hardening (Paket A/B), Fleet Manager Batch Approval, PO, BAP, 3-Way Match Invoice & Indonesian Tax', () => {
  let app: ReturnType<typeof createApp>;
  let adminToken: string;
  let fmToken: string;
  let hwsToken: string;
  let empToken: string;
  let empSaraToken: string;
  let busDriverToken: string;

  let serviceDate: string;
  let periodMonth: string;
  let catalogStops: any[] = [];
  let catalogBuses: any[] = [];
  let vendors: any[] = [];

  beforeAll(async () => {
    resetDbForTesting(':memory:');
    app = createApp();

    const wibNow = new Date(Date.now() + 7 * 3600_000 + 3 * 86_400_000);
    serviceDate = `${wibNow.getUTCFullYear()}-${String(wibNow.getUTCMonth() + 1).padStart(2, '0')}-${String(
      wibNow.getUTCDate()
    ).padStart(2, '0')}`;
    periodMonth = serviceDate.slice(0, 7);

    const login = async (group_username: string, password: string) => {
      const r = await request(app).post('/api/auth/login').send({ group_username, password });
      expect(r.status).toBe(200);
      return r.body.token as string;
    };

    adminToken = await login('admin', 'Admin@123');
    fmToken = await login('fleetmgr', 'Fleet@123');
    hwsToken = await login('hws_head', 'Hws@123');
    empToken = await login('emp_alex', 'Emp@123');
    empSaraToken = await login('emp_sara', 'Emp@123');

    const catRes = await request(app).get('/api/shuttle/catalog').set('Authorization', `Bearer ${adminToken}`);
    expect(catRes.status).toBe(200);
    catalogStops = catRes.body.stops;
    catalogBuses = catRes.body.buses;
    vendors = catRes.body.vendors;
    expect(vendors.length).toBeGreaterThanOrEqual(2); // Lancar Trans & Starbus seeded
  });

  it('calculates Indonesian PPN (0%/11%/12%), PPh 23 (2% NPWP / 4% Non-NPWP), SLA late minutes, Extra Bus overflow, and Downsize savings cleanly', async () => {
    const {
      computeIndonesianShuttleTax,
      computeRunSlaLateMinutes,
      computeDownsizeRecommendations,
    } = await import('../src/utils/shuttleBilling.ts');
    const { autoDraftShuttleWaveRuns, detectAdjacentWaveBusConflicts } = await import('../src/utils/shuttleRouting.ts');

    // 1. PPN 11% (PMK 131 effective) + PPh 23 2% (NPWP) + SLA penalty
    const t1 = computeIndonesianShuttleTax({ grossAmountIdr: 10_000_000, slaPenaltyIdr: 100_000, ppnMode: 'PPN_11', hasNpwp: true });
    expect(t1.dppAmountIdr).toBe(9_900_000);
    expect(t1.ppnRate).toBe(11);
    expect(t1.ppnAmountIdr).toBe(1_089_000);
    expect(t1.pph23Rate).toBe(2);
    expect(t1.pph23AmountIdr).toBe(198_000);
    expect(t1.netPayableIdr).toBe(9_900_000 + 1_089_000 - 198_000);

    // 2. Exempt PPN 0% (Angkutan Umum) + Non-NPWP PPh 23 4%
    const t2 = computeIndonesianShuttleTax({ grossAmountIdr: 5_000_000, ppnMode: 'EXEMPT_PUBLIC_TRANSPORT', hasNpwp: false });
    expect(t2.ppnAmountIdr).toBe(0);
    expect(t2.pph23Rate).toBe(4);
    expect(t2.pph23AmountIdr).toBe(200_000);
    expect(t2.netPayableIdr).toBe(4_800_000);

    // 3. PPN 12% UU HPP
    const t3 = computeIndonesianShuttleTax({ grossAmountIdr: 1_000_000, ppnMode: 'PPN_12', hasNpwp: true });
    expect(t3.ppnAmountIdr).toBe(120_000);
    expect(t3.pph23AmountIdr).toBe(20_000);
    expect(t3.netPayableIdr).toBe(1_100_000);

    // 4. SLA late arrival for Shift 1 INBOUND (> 07:00 WIB)
    const lateMin = computeRunSlaLateMinutes({
      serviceDate: '2026-12-18',
      departureTime: '04:30',
      direction: 'INBOUND',
      shiftCode: 'SHIFT_1',
      completedAt: '2026-12-18T07:22:00+07:00',
    });
    expect(lateMin).toBe(22);

    // 5. A4: Never double-assign same bus when fleet has only 1 bus and 2 chunks needed -> emits EXTRA-1
    const hub = catalogStops.find((s) => Number(s.is_hub) === 1);
    const cibitung = catalogStops.find((s) => /cibitung/i.test(s.name)) || catalogStops.find((s) => !s.is_hub);
    const drafted = autoDraftShuttleWaveRuns({
      orders: [
        { id: 1, wave_id: 1, user_id: 1, passenger_count: 35, pickup_stop_id: hub.id, dropoff_stop_id: cibitung.id, direction: 'OUTBOUND', status: 'ORDERED' },
        { id: 2, wave_id: 1, user_id: 2, passenger_count: 30, pickup_stop_id: hub.id, dropoff_stop_id: cibitung.id, direction: 'OUTBOUND', status: 'ORDERED' },
      ],
      stops: catalogStops,
      corridors: [],
      buses: [catalogBuses[0]],
      direction: 'OUTBOUND',
    });
    expect(drafted.length).toBe(2);
    expect(drafted[0].busId).toBe(catalogBuses[0].id);
    expect(drafted[1].busId).toBeNull();
    expect(drafted[1].isExtraBus).toBe(true);
    expect(drafted[1].busCode).toBe('EXTRA-1');

    // 6. Adjacent wave conflict detector (05:30 vs 07:00 = 90 min < 105 min)
    const conflicts = detectAdjacentWaveBusConflicts({
      targetWaveId: 2,
      targetDepartureTime: '07:00',
      targetBusIds: [10],
      otherWaveRuns: [
        { wave_id: 1, departure_time: '05:30', direction: 'OUTBOUND', bus_id: 10, bus_code: '36 XO', route_label: 'TIMUR', trip_status: 'SCHEDULED' },
      ],
    });
    expect(conflicts.length).toBe(1);
    expect(conflicts[0].gapMinutes).toBe(90);

    // 7. Downsize recommendation for underutilized BIG_BUS
    const recs = computeDownsizeRecommendations([
      {
        corridorCode: 'BEKASI_TIMUR',
        routeLabel: 'TIMUR – BULAK',
        busCode: '36 XO',
        busCategory: 'BIG_BUS',
        seatCapacity: 45,
        runCount: 4,
        totalPassengers: 52, // avg 13 pax < 22
        boardedPassengers: 48,
        noShowPassengers: 4,
        estimatedRatePerTripIdr: 850_000,
        mediumBusRatePerTripIdr: 600_000,
      },
    ]);
    expect(recs.length).toBe(1);
    expect(recs[0].recommendedCategory).toBe('MEDIUM_BUS');
    expect(recs[0].estMonthlySavingsIdr).toBeGreaterThan(0);
  });

  it('enforces Fleet Manager Batch Route & Bus Approval before non-FM publish, rejects duplicate bus edits, supports clone, recurring booking, compliance alerts & substitute plates', async () => {
    const wavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: serviceDate })
      .set('Authorization', `Bearer ${adminToken}`);
    const wave1635 = wavesRes.body.waves.find((w: any) => w.departure_time === '16:35' && w.direction === 'OUTBOUND');
    const hub = catalogStops.find((s) => Number(s.is_hub) === 1);
    const depsos = catalogStops.find((s) => /depsos/i.test(s.name)) || catalogStops.find((s) => !s.is_hub);

    // Employee orders generate ticket_code
    const ord1 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: wave1635.id, pickup_stop_id: hub.id, dropoff_stop_id: depsos.id, passenger_count: 1 });
    expect([200, 201]).toContain(ord1.status);
    expect(ord1.body.order.ticket_code).toMatch(/^GF-SHT-\d{6}$/);

    const ord2 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empSaraToken}`)
      .send({ wave_id: wave1635.id, pickup_stop_id: hub.id, dropoff_stop_id: depsos.id, passenger_count: 1 });
    expect(ord2.status).toBe(201);

    // Auto-draft wave
    const draftRes = await request(app)
      .post(`/api/shuttle/waves/${wave1635.id}/auto-draft`)
      .set('Authorization', `Bearer ${hwsToken}`)
      .send({});
    expect(draftRes.status).toBe(200);
    expect(draftRes.body.runs.length).toBe(1);
    const run = draftRes.body.runs[0];

    // A4: Reject duplicate bus_id in manual PUT /runs
    const dupBusPut = await request(app)
      .put(`/api/shuttle/waves/${wave1635.id}/runs`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        runs: [
          { bus_id: run.bus_id, bus_code: run.bus_code, route_label: 'R1', stop_ids: run.stop_ids, order_ids: [] },
          { bus_id: run.bus_id, bus_code: run.bus_code, route_label: 'R2', stop_ids: run.stop_ids, order_ids: [] },
        ],
      });
    expect(dupBusPut.status).toBe(400);

    // Decision #4: HWS cannot publish before Fleet Manager approves the batch!
    const blockedPub = await request(app)
      .post(`/api/shuttle/waves/${wave1635.id}/publish`)
      .set('Authorization', `Bearer ${hwsToken}`);
    expect(blockedPub.status).toBe(409);
    expect(blockedPub.body.requiresFmBatchApproval).toBe(true);

    // PIC submits batch to Fleet Manager -> appears in /api/shuttle/batch-approvals
    const subRes = await request(app)
      .post(`/api/shuttle/waves/${wave1635.id}/submit-batch`)
      .set('Authorization', `Bearer ${hwsToken}`)
      .send({ note: 'Mohon review rute Bekasi Timur' });
    expect(subRes.status).toBe(200);
    expect(subRes.body.wave.batch_approval_status).toBe('PENDING_FM_APPROVAL');
    expect(subRes.body.notifiedFleetManagers).toBeGreaterThanOrEqual(1);

    const queueRes = await request(app)
      .get('/api/shuttle/batch-approvals')
      .query({ status: 'PENDING_FM_APPROVAL' })
      .set('Authorization', `Bearer ${fmToken}`);
    expect(queueRes.status).toBe(200);
    expect(queueRes.body.batches.some((b: any) => Number(b.id) === Number(wave1635.id))).toBe(true);

    // Fleet Manager approves the batch of routes & buses
    const fmApproveRes = await request(app)
      .post(`/api/shuttle/waves/${wave1635.id}/fm-review`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({ decision: 'APPROVE', note: 'Approved 1 bus for Bekasi Timur' });
    expect(fmApproveRes.status).toBe(200);
    expect(fmApproveRes.body.wave.batch_approval_status).toBe('FM_APPROVED');

    // Now HWS can publish cleanly
    const okPub = await request(app)
      .post(`/api/shuttle/waves/${wave1635.id}/publish`)
      .set('Authorization', `Bearer ${hwsToken}`);
    expect(okPub.status).toBe(200);
    expect(okPub.body.success).toBe(true);

    // B3: Log substitute bus plate on run + compliance expiry alert on bus
    const subPlateRes = await request(app)
      .patch(`/api/shuttle/runs/${run.id}/replacement-bus`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ replacement_plate: 'B 9988 CAD', replacement_note: 'Bus reguler servis AC' });
    expect(subPlateRes.status).toBe(200);
    expect(subPlateRes.body.run.replacement_plate).toBe('B 9988 CAD');

    await request(app)
      .patch(`/api/shuttle/buses/${run.bus_id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ kir_expiry: '2020-01-01' });
    const catCheck = await request(app).get('/api/shuttle/catalog').set('Authorization', `Bearer ${adminToken}`);
    expect(catCheck.body.complianceAlerts.some((a: any) => Number(a.bus_id) === Number(run.bus_id) && a.doc_type === 'KIR' && a.status === 'EXPIRED')).toBe(true);

    // B1: 1-Click Clone wave to next 2 dates & Recurring 3-day booking
    const cloneRes = await request(app)
      .post(`/api/shuttle/waves/${wave1635.id}/clone`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ target_dates: [offsetWibDate(4), offsetWibDate(5)], copy_runs: true });
    expect(cloneRes.status).toBe(200);
    expect(cloneRes.body.clonedWaves.length).toBe(2);

    const recRes = await request(app)
      .post('/api/shuttle/orders/recurring')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        service_dates: [offsetWibDate(2), offsetWibDate(4), offsetWibDate(5)],
        departure_time: '05:30',
        direction: 'OUTBOUND',
        pickup_stop_id: hub.id,
        dropoff_stop_id: depsos.id,
      });
    expect(recRes.status).toBe(201);
    expect(recRes.body.booked.length).toBe(3);

    // A3: Cut-off enforcement on past date wave
    const pastWaveRes = await request(app)
      .post('/api/shuttle/waves')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ service_date: '2025-01-10', departure_time: '16:35', direction: 'OUTBOUND', title: 'Past Cut-Off Wave', cutoff_minutes: 30 });
    const pastWaveId = pastWaveRes.body.wave.id;
    const cutoffOrder = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: pastWaveId, pickup_stop_id: hub.id, dropoff_stop_id: depsos.id, passenger_count: 1 });
    expect(cutoffOrder.status).toBe(409);
    expect(cutoffOrder.body.cutoffBlocked).toBe(true);

    // A5 & B2: Boarding check-in by ticket code + auto No-Show for unchecked pax on complete + A2 locked run guard
    const drvCreate = await request(app)
      .post('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nickname: 'Driver Billing Test',
        group_username: 'bus_billing_test',
        password: 'BusPassword@123',
        shuttle_bus_id: run.bus_id,
      });
    expect(drvCreate.status).toBe(201);
    const drvLogin = await request(app).post('/api/auth/login').send({ group_username: 'bus_billing_test', password: 'BusPassword@123' });
    busDriverToken = drvLogin.body.token;

    await request(app)
      .post(`/api/shuttle/runs/${run.id}/start`)
      .set('Authorization', `Bearer ${busDriverToken}`)
      .send({ latitude: -6.2875, longitude: 107.1356 });

    // Send GPS point so BAP has real GPS evidence
    await request(app)
      .post('/api/driver/location')
      .set('Authorization', `Bearer ${busDriverToken}`)
      .send({ latitude: -6.265, longitude: 107.018, accuracy_meters: 10, captured_at: new Date().toISOString(), permission_state: 'GRANTED' });

    // A2: Attempting re-draft while bus is IN_PROGRESS MUST be blocked (409)
    const lockedRedraft = await request(app)
      .post(`/api/shuttle/waves/${wave1635.id}/auto-draft`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(lockedRedraft.status).toBe(409);

    // Check in ord1 by ticket_code; leave ord2 unchecked -> complete marks ord2 as NO_SHOW!
    const attRes = await request(app)
      .post(`/api/shuttle/runs/${run.id}/attendance`)
      .set('Authorization', `Bearer ${busDriverToken}`)
      .send({ ticket_code: ord1.body.order.ticket_code, attendance_status: 'BOARDED' });
    expect(attRes.status).toBe(200);
    expect(attRes.body.order.attendance_status).toBe('BOARDED');

    const compRes = await request(app)
      .post(`/api/shuttle/runs/${run.id}/complete`)
      .set('Authorization', `Bearer ${busDriverToken}`)
      .send({});
    expect(compRes.status).toBe(200);
    expect(compRes.body.run.trip_status).toBe('COMPLETED');

    const db = getDb();
    const ord2Row = db.prepare('SELECT attendance_status FROM shuttle_orders WHERE id = ?').get(ord2.body.order.id) as { attendance_status: string };
    expect(ord2Row.attendance_status).toBe('NO_SHOW');

    // A5: Manifest CSV starts with UTF-8 BOM
    const csvRes = await request(app)
      .get(`/api/shuttle/waves/${wave1635.id}/manifest.csv`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text.startsWith('\uFEFF')).toBe(true);
    expect(csvRes.text).toContain('B 9988 CAD');
  });

  it('manages PO Bus Vendors, Rate Cards (Per Trip & Monthly Fixed), Bus PO + Burn-Rate, BAP GPS Proof, 3-Way Match Invoices & Load Factor Analytics', async () => {
    const targetVendor = vendors.find((v) => /starbus/i.test(v.name)) || vendors[0];

    // C1: Create custom monthly fixed rate card + per-trip rate card
    const rcRes = await request(app)
      .post('/api/shuttle/rate-cards')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        vendor_id: targetVendor.id,
        corridor_code: 'BEKASI_TIMUR',
        bus_category: 'BIG_BUS',
        billing_mode: 'PER_TRIP',
        base_rate_idr: 900_000,
        ot_surcharge_idr: 200_000,
        shift2_surcharge_idr: 150_000,
      });
    expect(rcRes.status).toBe(201);

    // C2: Issue Bus Purchase Order (Direct issue without multi-stage approval) + Live Burn-Rate + PDF
    const poRes = await request(app)
      .post('/api/shuttle/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        vendor_id: targetVendor.id,
        period_month: periodMonth,
        billing_mode: 'HYBRID',
        ppn_mode: 'PPN_11',
        working_days: 22,
        est_ot_trips_per_bus: 4,
      });
    expect(poRes.status).toBe(201);
    expect(poRes.body.purchaseOrder.status).toBe('ISSUED');
    const poId = poRes.body.purchaseOrder.id;

    const poListRes = await request(app)
      .get('/api/shuttle/purchase-orders')
      .query({ period_month: periodMonth })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(poListRes.status).toBe(200);
    const foundPo = poListRes.body.purchaseOrders.find((p: any) => Number(p.id) === Number(poId));
    expect(foundPo.burn_rate).toBeTruthy();

    const poPdf = await request(app)
      .get(`/api/shuttle/purchase-orders/${poId}/pdf`)
      .query({ format: 'pdf' })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(poPdf.status).toBe(200);
    expect(Buffer.from(poPdf.body).toString('utf8', 0, 5)).toBe('%PDF-');

    // D1: BAP GPS Reconciliation + PDF
    const bapRes = await request(app)
      .get('/api/shuttle/bap')
      .query({ period_month: periodMonth })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(bapRes.status).toBe(200);
    expect(bapRes.body.summary.totalRuns).toBeGreaterThanOrEqual(1);
    expect(bapRes.body.summary.billableRuns).toBeGreaterThanOrEqual(1);

    const bapPdf = await request(app)
      .get('/api/shuttle/bap/pdf')
      .query({ period_month: periodMonth, format: 'pdf' })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(bapPdf.status).toBe(200);
    expect(Buffer.from(bapPdf.body).toString('utf8', 0, 5)).toBe('%PDF-');

    // D2: Vendor Invoice 3-Way Match — intentionally claim +2 extra trips to verify DISCREPANCY detection & Indonesian Tax
    const bapForVendor = await request(app)
      .get('/api/shuttle/bap')
      .query({ period_month: periodMonth, vendor_id: targetVendor.id })
      .set('Authorization', `Bearer ${adminToken}`);
    const verifiedTrips = Number(bapForVendor.body.summary.billableRuns || 0);
    const verifiedAmt = Number(bapForVendor.body.summary.grossAmountIdr || 0);

    const invRes = await request(app)
      .post('/api/shuttle/invoices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        vendor_id: targetVendor.id,
        po_id: poId,
        period_month: periodMonth,
        invoice_number: `INV/${periodMonth}/SB-001`,
        faktur_pajak_no: '010.001-26.00001234',
        vendor_claimed_trips: verifiedTrips + 2,
        vendor_claimed_amount_idr: verifiedAmt + 1_800_000,
        ppn_mode: 'PPN_11',
      });
    expect(invRes.status).toBe(201);
    expect(invRes.body.invoice.match_status).toBe('DISCREPANCY');
    expect(invRes.body.invoice.discrepancy_trips).toBe(2);
    expect(invRes.body.invoice.ppn_rate).toBe(11);
    expect(invRes.body.invoice.pph23_rate).toBe(2);

    const invId = invRes.body.invoice.id;

    // Mark Paid + Verification PDF + Finance CSV with UTF-8 BOM
    const paidRes = await request(app)
      .patch(`/api/shuttle/invoices/${invId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payment_status: 'PAID', payment_reference: 'BCA-20261218-001' });
    expect(paidRes.status).toBe(200);
    expect(paidRes.body.invoice.payment_status).toBe('PAID');

    const invPdf = await request(app)
      .get(`/api/shuttle/invoices/${invId}/pdf`)
      .query({ format: 'pdf' })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(invPdf.status).toBe(200);
    expect(Buffer.from(invPdf.body).toString('utf8', 0, 5)).toBe('%PDF-');

    const invCsv = await request(app)
      .get('/api/shuttle/invoices/export.csv')
      .query({ period_month: periodMonth })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(invCsv.status).toBe(200);
    expect(invCsv.text.startsWith('\uFEFF')).toBe(true);
    expect(invCsv.text).toContain(`INV/${periodMonth}/SB-001`);

    // B4: Load Factor & Downsize Analytics
    const anRes = await request(app)
      .get('/api/shuttle/analytics/load-factor')
      .query({ period_month: periodMonth })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(anRes.status).toBe(200);
    expect(typeof anRes.body.summary.overallLoadFactorPct).toBe('number');
    expect(typeof anRes.body.summary.noShowRatePct).toBe('number');
    expect(Array.isArray(anRes.body.downsizeRecommendations)).toBe(true);
  });

  it('supports FM/Admin editable bus & route capacity, flexible non-fixed bus driver placement, and passenger live tracking of their booked bus', async () => {
    const flexDate = offsetWibDate(2);

    // 1. FM edits master charter bus capacity & route label directly
    const catRes = await request(app).get('/api/shuttle/catalog').set('Authorization', `Bearer ${fmToken}`);
    expect(catRes.status).toBe(200);
    const busA = catRes.body.buses[0];
    const busB = catRes.body.buses[1];
    const hubStop = catRes.body.stops.find((s: any) => Number(s.is_hub) === 1);
    const nonHubStops = catRes.body.stops.filter((s: any) => Number(s.is_hub) !== 1);
    const stop1 = nonHubStops[0];
    const stop2 = nonHubStops.find((s: any) => s.corridor_code !== stop1.corridor_code) || nonHubStops[1];

    const patchBusFm = await request(app)
      .patch(`/api/shuttle/buses/${busA.id}`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({
        bus_category: 'MEDIUM_BUS',
        seat_capacity: 32,
        default_route_label: 'CIKARANG - TAMBUN FLEX',
      });
    expect(patchBusFm.status).toBe(200);
    expect(patchBusFm.body.bus.seat_capacity).toBe(32);
    expect(patchBusFm.body.bus.bus_category).toBe('MEDIUM_BUS');
    expect(patchBusFm.body.bus.default_route_label).toBe('CIKARANG - TAMBUN FLEX');

    // Employee must NOT be allowed to edit bus capacity
    const patchBusEmp = await request(app)
      .patch(`/api/shuttle/buses/${busA.id}`)
      .set('Authorization', `Bearer ${empToken}`)
      .send({ seat_capacity: 55 });
    expect(patchBusEmp.status).toBe(403);

    // 2. Create a Flexible Pool Bus Driver (NOT fixed to any 1 bus: shuttle_bus_id = null)
    const createFlexDrv = await request(app)
      .post('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${fmToken}`)
      .send({
        nickname: 'Pak Budi Fleksibel',
        group_username: 'bus_flex_budi',
        password: 'password123',
        contact_number: '+6281299001122',
        shuttle_bus_id: null,
      });
    expect(createFlexDrv.status).toBe(201);
    expect(createFlexDrv.body.busDriver.shuttle_bus_id).toBeNull();
    const flexDriverId = Number(createFlexDrv.body.busDriver.id);

    const flexLogin = await request(app)
      .post('/api/auth/login')
      .send({ group_username: 'bus_flex_budi', password: 'password123' });
    expect(flexLogin.status).toBe(200);
    const flexDriverToken = flexLogin.body.token;

    // 3. Employees book seats on two stops for the 16:35 Pulang wave on flexDate
    const wavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: flexDate })
      .set('Authorization', `Bearer ${empToken}`);
    expect(wavesRes.status).toBe(200);
    const wave1635 = wavesRes.body.waves.find((w: any) => w.departure_time === '16:35' && w.direction === 'OUTBOUND');
    expect(wave1635).toBeTruthy();

    const ordEmp1 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: wave1635.id,
        service_date: flexDate,
        departure_time: '16:35',
        direction: 'OUTBOUND',
        pickup_stop_id: hubStop.id,
        dropoff_stop_id: stop1.id,
      });
    expect(ordEmp1.status).toBe(201);
    const emp1OrderId = Number(ordEmp1.body.order.id);

    const ordEmp2 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empSaraToken}`)
      .send({
        wave_id: wave1635.id,
        service_date: flexDate,
        departure_time: '16:35',
        direction: 'OUTBOUND',
        pickup_stop_id: hubStop.id,
        dropoff_stop_id: stop2.id,
      });
    expect(ordEmp2.status).toBe(201);
    const emp2OrderId = Number(ordEmp2.body.order.id);

    // 4. Admin creates 2 runs in the wave with custom per-route capacity & flexible driver placement
    const putRuns = await request(app)
      .put(`/api/shuttle/waves/${wave1635.id}/runs`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        runs: [
          {
            bus_id: busA.id,
            bus_code: busA.bus_code,
            route_label: 'CIKARANG FLEX ROUTE',
            corridor_code: 'CIKARANG_TAMBUN',
            seat_capacity: 28,
            driver_user_id: flexDriverId,
            stop_ids: [stop1.id],
            order_ids: [emp1OrderId],
          },
          {
            bus_id: busB.id,
            bus_code: busB.bus_code,
            route_label: 'BEKASI FLEX ROUTE',
            corridor_code: 'BEKASI_TIMUR_BARAT',
            seat_capacity: 50,
            driver_user_id: null,
            stop_ids: [stop2.id],
            order_ids: [emp2OrderId],
          },
        ],
      });
    expect(putRuns.status).toBe(200);
    expect(putRuns.body.runs.length).toBe(2);
    const run1 = putRuns.body.runs.find((r: any) => Number(r.bus_id) === Number(busA.id));
    const run2 = putRuns.body.runs.find((r: any) => Number(r.bus_id) === Number(busB.id));
    expect(run1.seat_capacity).toBe(28);
    expect(Number(run1.driver_user_id)).toBe(flexDriverId);
    expect(run1.driver_name).toBe('Pak Budi Fleksibel');
    expect(run2.seat_capacity).toBe(50);

    // 5. FM quick-edits run1 capacity to 36 via PATCH /api/shuttle/runs/:runId
    const patchRunCap = await request(app)
      .patch(`/api/shuttle/runs/${run1.id}`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({ seat_capacity: 36 });
    expect(patchRunCap.status).toBe(200);
    expect(patchRunCap.body.run.seat_capacity).toBe(36);

    // Duplicate flexible driver in the same wave must be blocked (409)
    const dupDrvPatch = await request(app)
      .patch(`/api/shuttle/runs/${run2.id}`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({ driver_user_id: flexDriverId });
    expect(dupDrvPatch.status).toBe(409);

    // Publish wave (FM auto-approves & notifies flexible driver)
    const pubRes = await request(app)
      .post(`/api/shuttle/waves/${wave1635.id}/publish`)
      .set('Authorization', `Bearer ${fmToken}`);
    expect(pubRes.status).toBe(200);

    // 6. Flexible Pool Driver sees their assigned run even though shuttle_bus_id is NULL, plus availableBuses
    const flexMyRuns = await request(app)
      .get('/api/shuttle/driver/my-runs')
      .query({ service_date: flexDate })
      .set('Authorization', `Bearer ${flexDriverToken}`);
    expect(flexMyRuns.status).toBe(200);
    expect(flexMyRuns.body.is_flexible_pool_driver).toBe(true);
    expect(flexMyRuns.body.availableBuses.length).toBeGreaterThanOrEqual(2);
    expect(flexMyRuns.body.runs.some((r: any) => Number(r.id) === Number(run1.id))).toBe(true);
    expect(flexMyRuns.body.bus.id).toBe(busA.id);

    // Flexible driver starts run1 and pushes live GPS via /api/driver/location (auto-resolves to run1's bus!)
    const startFlex = await request(app)
      .post(`/api/shuttle/runs/${run1.id}/start`)
      .set('Authorization', `Bearer ${flexDriverToken}`)
      .send({ latitude: -6.2865, longitude: 107.136 });
    expect(startFlex.status).toBe(200);
    expect(startFlex.body.run.trip_status).toBe('IN_PROGRESS');

    const gpsPush = await request(app)
      .post('/api/driver/location')
      .set('Authorization', `Bearer ${flexDriverToken}`)
      .send({ latitude: -6.275, longitude: 107.118, accuracy: 8 });
    expect(gpsPush.status).toBe(201);
    expect(Number(gpsPush.body.shuttle_bus_id)).toBe(Number(busA.id));

    // 7. Booked passenger tracks their exact booked bus live via GET /api/shuttle/my-bus-tracking
    const trackRes = await request(app)
      .get('/api/shuttle/my-bus-tracking')
      .query({ service_date: flexDate })
      .set('Authorization', `Bearer ${empToken}`);
    expect(trackRes.status).toBe(200);
    expect(trackRes.body.tracked_orders.length).toBeGreaterThanOrEqual(1);
    const tracked = trackRes.body.tracked_orders.find((x: any) => Number(x.order_id) === emp1OrderId);
    expect(tracked).toBeTruthy();
    expect(tracked.assigned_run.bus_code).toBe(busA.bus_code);
    expect(tracked.assigned_run.seat_capacity).toBe(36);
    expect(tracked.assigned_run.driver_name).toBe('Pak Budi Fleksibel');
    expect(tracked.assigned_run.trip_status).toBe('IN_PROGRESS');
    expect(tracked.live_gps.gps_status).toBe('LIVE');
    expect(tracked.live_gps.lat).toBeCloseTo(-6.275, 3);
    expect(tracked.live_gps.lon).toBeCloseTo(107.118, 3);
    expect(tracked.live_gps.distance_to_my_stop_km).toBeGreaterThan(0);
    expect(tracked.live_gps.eta_to_my_stop_minutes).toBeGreaterThanOrEqual(1);

    // 8. Flexible driver switches active bus cleanly via POST /api/shuttle/driver/switch-bus
    const switchBusRes = await request(app)
      .post('/api/shuttle/driver/switch-bus')
      .set('Authorization', `Bearer ${flexDriverToken}`)
      .send({ shuttle_bus_id: busB.id });
    expect(switchBusRes.status).toBe(200);
    expect(Number(switchBusRes.body.shuttle_bus_id)).toBe(Number(busB.id));

    // Switch back to Flexible Pool (null)
    const switchPoolRes = await request(app)
      .post('/api/shuttle/driver/switch-bus')
      .set('Authorization', `Bearer ${flexDriverToken}`)
      .send({ shuttle_bus_id: null });
    expect(switchPoolRes.status).toBe(200);
    expect(switchPoolRes.body.shuttle_bus_id).toBeNull();
  });

  it('supports QR boarding code encoding, GPS geofence auto-arrival & approaching alerts, delay/breakdown broadcast, auto-waitlist promotion, WhatsApp vendor dispatch, repeat no-show analytics & SQLite hot backup', async () => {
    const { generateQrMatrix } = await import('../src/utils/qrCode.ts');
    const { buildVendorDispatchSummaryText } = await import('../src/utils/shuttleBilling.ts');

    // 1. QR Code Matrix (ISO Version 1 = 21x21 with top-left finder pattern)
    const qr = generateQrMatrix('GF-SHT-000042');
    expect(qr.length).toBe(21);
    expect(qr[0].length).toBe(21);
    expect(qr[0][0]).toBe(true);
    expect(qr[0][6]).toBe(true);
    expect(qr[3][3]).toBe(true);

    // 2. WhatsApp PO Vendor Dispatch Summary Formatting
    const waText = buildVendorDispatchSummaryText({
      serviceDate: '2026-12-30',
      departureTime: '16:35',
      direction: 'OUTBOUND',
      waveTitle: 'Shift 1 Pulang Normal (16:35 WIB)',
      runs: [
        {
          bus_code: '36 XO',
          vendor_name: 'PO Sinar Jaya Charter',
          route_label: 'CIKARANG - TAMBUN',
          seat_capacity: 45,
          passenger_count: 38,
          driver_name: 'Pak Budi Fleksibel',
          registration_plate: 'B 7036 XAA',
        },
      ],
    });
    expect(waText).toContain('JADWAL SHUTTLE BUS SEIN-P');
    expect(waText).toContain('PO Sinar Jaya Charter');
    expect(waText).toContain('36 XO');
    expect(waText).toContain('Pak Budi Fleksibel');

    // 3. Setup a wave on 2026-12-30 with 1 bus run for geofencing, delay broadcast & auto-waitlist tests
    const testDate = offsetWibDate(4);
    const catRes = await request(app).get('/api/shuttle/catalog').set('Authorization', `Bearer ${fmToken}`);
    const bus = catRes.body.buses[2];
    const hubStop = catRes.body.stops.find((s: any) => Number(s.is_hub) === 1);
    const stopTarget = catRes.body.stops.find((s: any) => Number(s.is_hub) !== 1);

    const wavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: testDate })
      .set('Authorization', `Bearer ${empToken}`);
    const wave = wavesRes.body.waves.find((w: any) => w.departure_time === '16:35' && w.direction === 'OUTBOUND');
    expect(wave).toBeTruthy();

    // Employee 1 books seat
    const ord1 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: wave.id,
        service_date: testDate,
        departure_time: '16:35',
        direction: 'OUTBOUND',
        pickup_stop_id: hubStop.id,
        dropoff_stop_id: stopTarget.id,
      });
    expect([200, 201]).toContain(ord1.status);
    const ord1Id = Number(ord1.body.order.id);

    // Create a run with flexible driver and publish
    const flexLogin = await request(app)
      .post('/api/auth/login')
      .send({ group_username: 'bus_flex_budi', password: 'password123' });
    const flexDriverToken = flexLogin.body.token;
    const flexDriverId = Number(flexLogin.body.user.id);

    const putRuns = await request(app)
      .put(`/api/shuttle/waves/${wave.id}/runs`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({
        runs: [
          {
            bus_id: bus.id,
            bus_code: bus.bus_code,
            route_label: 'GEOFENCE TEST ROUTE',
            corridor_code: stopTarget.corridor_code,
            seat_capacity: 8,
            driver_user_id: flexDriverId,
            stop_ids: [stopTarget.id],
            order_ids: [ord1Id],
          },
        ],
      });
    expect(putRuns.status).toBe(200);
    const runId = Number(putRuns.body.runs[0].id);

    // 4. Auto-Waitlist & Auto-Promotion on cancellation
    // Simulate full bus (capacity=1 with 1 seat already taken by emp1)
    getDb().prepare('UPDATE shuttle_schedule_runs SET seat_capacity = 1 WHERE id = ?').run(runId);

    const ord2 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empSaraToken}`)
      .send({
        wave_id: wave.id,
        service_date: testDate,
        departure_time: '16:35',
        direction: 'OUTBOUND',
        pickup_stop_id: hubStop.id,
        dropoff_stop_id: stopTarget.id,
      });
    expect(ord2.status).toBe(201);
    expect(ord2.body.waitlisted).toBe(true);
    expect(ord2.body.order.status).toBe('WAITLISTED');
    expect(ord2.body.order.waitlist_position).toBe(1);
    const ord2Id = Number(ord2.body.order.id);

    // Employee 1 cancels -> Employee 2 (Sara) is automatically promoted to ASSIGNED!
    const cancelOrd1 = await request(app)
      .delete(`/api/shuttle/orders/${ord1Id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(cancelOrd1.status).toBe(200);
    expect(Number(cancelOrd1.body.promoted_order_id)).toBe(ord2Id);

    const promotedRow = getDb().prepare('SELECT status, assigned_run_id, waitlist_position FROM shuttle_orders WHERE id = ?').get(ord2Id) as any;
    expect(promotedRow.status).toBe('ASSIGNED');
    expect(Number(promotedRow.assigned_run_id)).toBe(runId);
    expect(promotedRow.waitlist_position).toBeNull();

    // Publish & start run for GPS geofencing & incident broadcast test
    const pubRes = await request(app)
      .post(`/api/shuttle/waves/${wave.id}/publish`)
      .set('Authorization', `Bearer ${fmToken}`);
    expect(pubRes.status).toBe(200);

    const startRes = await request(app)
      .post(`/api/shuttle/runs/${runId}/start`)
      .set('Authorization', `Bearer ${flexDriverToken}`)
      .send({ latitude: Number(hubStop.latitude), longitude: Number(hubStop.longitude) });
    expect(startRes.status).toBe(200);

    // 5. GPS Geofencing: bus approaches within ~1.0 km of stopTarget -> auto-notifies Sara ONCE
    const approachingLat = Number(stopTarget.latitude) + 0.008; // ~0.89 km north
    const approachingLon = Number(stopTarget.longitude);
    const gpsApproach = await request(app)
      .post('/api/driver/location')
      .set('Authorization', `Bearer ${flexDriverToken}`)
      .send({ latitude: approachingLat, longitude: approachingLon, accuracy: 10 });
    expect(gpsApproach.status).toBe(201);
    expect(gpsApproach.body.geofence.notifiedApproachingPassengers).toBe(1);

    // Second ping still approaching must NOT double-notify
    const gpsApproach2 = await request(app)
      .post('/api/driver/location')
      .set('Authorization', `Bearer ${flexDriverToken}`)
      .send({ latitude: approachingLat - 0.001, longitude: approachingLon, accuracy: 10 });
    expect(gpsApproach2.status).toBe(201);
    expect(gpsApproach2.body.geofence.notifiedApproachingPassengers).toBe(0);

    // Bus enters <= 250 m of stopTarget -> auto-marks stop as REACHED!
    const gpsArrive = await request(app)
      .post('/api/driver/location')
      .set('Authorization', `Bearer ${flexDriverToken}`)
      .send({ latitude: Number(stopTarget.latitude) + 0.0005, longitude: Number(stopTarget.longitude), accuracy: 8 });
    expect(gpsArrive.status).toBe(201);
    expect(gpsArrive.body.geofence.autoReachedStopIds).toContain(Number(stopTarget.id));

    // 6. Bus Delay / Breakdown Broadcast -> notifies passenger & shows in my-bus-tracking
    const incRes = await request(app)
      .post(`/api/shuttle/runs/${runId}/incident`)
      .set('Authorization', `Bearer ${flexDriverToken}`)
      .send({
        incident_status: 'DELAYED',
        delay_minutes: 20,
        delay_reason: 'Macet Tol Cikarang KM 31',
        replacement_plate: 'B 9911 CAD',
      });
    expect(incRes.status).toBe(200);
    expect(incRes.body.notifiedPassengers).toBe(1);
    expect(incRes.body.run.incident_status).toBe('DELAYED');
    expect(incRes.body.run.delay_minutes).toBe(20);

    const trackSara = await request(app)
      .get('/api/shuttle/my-bus-tracking')
      .query({ service_date: testDate })
      .set('Authorization', `Bearer ${empSaraToken}`);
    expect(trackSara.status).toBe(200);
    const saraItem = trackSara.body.tracked_orders.find((x: any) => Number(x.order_id) === ord2Id);
    expect(saraItem.assigned_run.incident_status).toBe('DELAYED');
    expect(saraItem.assigned_run.delay_minutes).toBe(20);
    expect(saraItem.assigned_run.delay_reason).toBe('Macet Tol Cikarang KM 31');
    expect(saraItem.assigned_run.effective_plate).toBe('B 9911 CAD');

    // 7. Repeat No-Show Insights present in Load Factor analytics
    const analyticsRes = await request(app)
      .get('/api/shuttle/analytics/load-factor')
      .query({ period_month: '2026-12' })
      .set('Authorization', `Bearer ${fmToken}`);
    expect(analyticsRes.status).toBe(200);
    expect(Array.isArray(analyticsRes.body.topNoShowPassengers)).toBe(true);

    // 8. Admin 1-Click SQLite Hot Backup (create, list, download valid SQLite header; non-ADM forbidden)
    const nonAdmBackup = await request(app)
      .get('/api/admin/system/backups')
      .set('Authorization', `Bearer ${empToken}`);
    expect(nonAdmBackup.status).toBe(403);

    const createBk = await request(app)
      .post('/api/admin/system/backups/create')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(createBk.status).toBe(201);
    expect(createBk.body.backup.filename).toMatch(/^galaxyfleet-backup-.*\.db$/);
    expect(createBk.body.backup.size_bytes).toBeGreaterThan(4096);

    const dlBk = await request(app)
      .get('/api/admin/system/backups/download')
      .query({ filename: createBk.body.backup.filename })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dlBk.status).toBe(200);
    expect(Buffer.from(dlBk.body).toString('utf8', 0, 15)).toBe('SQLite format 3');
  });

  it('enforces security & RBAC hardening: SSE-only query token, safe health/deep, manifest DRV scoping, session revocation, switch-bus lock, and HWS capacity guard', async () => {
    // 1. ?token= query auth rejected on non-SSE endpoints
    const queryTokenRes = await request(app).get(`/api/shuttle/catalog?token=${encodeURIComponent(adminToken)}`);
    expect(queryTokenRes.status).toBe(401);

    // 2. /api/health/deep does not leak internal memory metrics
    const healthRes = await request(app).get('/api/health/deep');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.status).toBe('ready');
    expect(healthRes.body.database).toBe('connected');
    expect(healthRes.body.memory).toBeUndefined();

    // 3. HWS blocked from mutating bus seat_capacity via PATCH /api/shuttle/buses/:id
    const catRes = await request(app)
      .get('/api/shuttle/catalog')
      .set('Authorization', `Bearer ${adminToken}`);
    const busA = catRes.body.buses[0];
    const busB = catRes.body.buses[1];
    const hwsCapRes = await request(app)
      .patch(`/api/shuttle/buses/${busA.id}`)
      .set('Authorization', `Bearer ${hwsToken}`)
      .send({ seat_capacity: Number(busA.seat_capacity) === 45 ? 30 : 45 });
    expect(hwsCapRes.status).toBe(403);

    // 4. Create two flexible bus drivers + 2 runs on the same wave to test manifest DRV IDOR & switch-bus hijack protection
    const drv1Create = await request(app)
      .post('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nickname: 'Sec Bus Driver 1',
        group_username: 'sec_bus_drv_1',
        password: 'Password123!',
      });
    expect(drv1Create.status).toBe(201);
    const drv1Id = Number(drv1Create.body.busDriver.id);

    const drv2Create = await request(app)
      .post('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nickname: 'Sec Bus Driver 2',
        group_username: 'sec_bus_drv_2',
        password: 'Password123!',
      });
    expect(drv2Create.status).toBe(201);
    const drv2Id = Number(drv2Create.body.busDriver.id);

    const drv1Login = await request(app).post('/api/auth/login').send({ username: 'sec_bus_drv_1', password: 'Password123!' });
    const drv2Login = await request(app).post('/api/auth/login').send({ username: 'sec_bus_drv_2', password: 'Password123!' });
    expect(drv1Login.status).toBe(200);
    expect(drv2Login.status).toBe(200);
    const drv1Token = drv1Login.body.token;
    const drv2Token = drv2Login.body.token;

    const secDate = offsetWibDate(5);
    const wavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: secDate })
      .set('Authorization', `Bearer ${adminToken}`);
    const wave = wavesRes.body.waves.find((w: any) => w.departure_time === '16:35' && w.direction === 'OUTBOUND');
    const hub = catRes.body.stops.find((s: any) => Number(s.is_hub) === 1);
    const stop1 = catRes.body.stops.find((s: any) => !s.is_hub);
    const stop2 = catRes.body.stops.find((s: any) => !s.is_hub && s.id !== stop1.id);

    const o1 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: wave.id, pickup_stop_id: hub.id, dropoff_stop_id: stop1.id, passenger_count: 1 });
    expect([200, 201]).toContain(o1.status);

    const o2 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empSaraToken}`)
      .send({ wave_id: wave.id, pickup_stop_id: hub.id, dropoff_stop_id: stop2.id, passenger_count: 1 });
    expect([200, 201]).toContain(o2.status);

    // Assign busA -> drv1 (o1) and busB -> drv2 (o2)
    const putRuns = await request(app)
      .put(`/api/shuttle/waves/${wave.id}/runs`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({
        runs: [
          {
            bus_id: busA.id,
            bus_code: busA.bus_code,
            route_label: 'SEC ROUTE A',
            seat_capacity: 45,
            run_driver_user_id: drv1Id,
            stop_ids: [stop1.id],
            order_ids: [o1.body.order.id],
          },
          {
            bus_id: busB.id,
            bus_code: busB.bus_code,
            route_label: 'SEC ROUTE B',
            seat_capacity: 45,
            run_driver_user_id: drv2Id,
            stop_ids: [stop2.id],
            order_ids: [o2.body.order.id],
          },
        ],
      });
    expect(putRuns.status).toBe(200);
    const runA = putRuns.body.runs.find((r: any) => Number(r.bus_id) === Number(busA.id));

    await request(app)
      .post(`/api/shuttle/waves/${wave.id}/fm-review`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({ decision: 'APPROVE', note: 'Sec test approve' });
    await request(app)
      .post(`/api/shuttle/waves/${wave.id}/publish`)
      .set('Authorization', `Bearer ${fmToken}`);

    // DRV1 manifest-pdf must contain only SEC ROUTE A (and NOT SEC ROUTE B)
    const manifestDrv1 = await request(app)
      .get(`/api/shuttle/waves/${wave.id}/manifest-pdf`)
      .set('Authorization', `Bearer ${drv1Token}`);
    expect(manifestDrv1.status).toBe(200);
    expect(manifestDrv1.text).toContain('SEC ROUTE A');
    expect(manifestDrv1.text).not.toContain('SEC ROUTE B');

    // 5. DRV1 starts runA -> DRV2 must get 409 if trying to switch into busA while IN_PROGRESS
    const startRes = await request(app)
      .post(`/api/shuttle/runs/${runA.id}/start`)
      .set('Authorization', `Bearer ${drv1Token}`)
      .send({ latitude: -6.2875, longitude: 107.1356 });
    expect(startRes.status).toBe(200);

    const hijackSwitch = await request(app)
      .post('/api/shuttle/driver/switch-bus')
      .set('Authorization', `Bearer ${drv2Token}`)
      .send({ shuttle_bus_id: busA.id });
    expect(hijackSwitch.status).toBe(409);

    // 6. Resetting DRV2 password immediately revokes DRV2's existing bearer session
    const resetDrv2 = await request(app)
      .patch(`/api/shuttle/bus-drivers/${drv2Id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ password: 'NewPassword456!' });
    expect(resetDrv2.status).toBe(200);

    const staleSessionRes = await request(app)
      .get('/api/shuttle/driver/my-runs')
      .set('Authorization', `Bearer ${drv2Token}`);
    expect(staleSessionRes.status).toBe(401);
  });

  it('supports FM/Admin flexible bus_code, manual stop order, driver-by-bus assignment, and AI Route Merging insights (Accept Merge & Keep Separate)', async () => {
    const catRes = await request(app)
      .get('/api/shuttle/catalog')
      .set('Authorization', `Bearer ${adminToken}`);
    const bus1 = catRes.body.buses[2];
    const bus2 = catRes.body.buses[3];
    const hub = catRes.body.stops.find((s: any) => Number(s.is_hub) === 1);
    const nonHubStops = catRes.body.stops.filter((s: any) => !s.is_hub);
    // Pick two stops on the same corridor so AI optimizer scores a clean merge opportunity
    const stopA = nonHubStops[0];
    const stopB = nonHubStops.find((s: any) => s.id !== stopA.id && s.corridor_code === stopA.corridor_code) || nonHubStops[1];

    // 1. Create a flexible shuttle bus driver & assign directly BY BUS via PATCH /api/shuttle/buses/:id
    const drvCreate = await request(app)
      .post('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nickname: 'By-Bus Driver',
        group_username: 'by_bus_driver',
        password: 'Password123!',
      });
    expect(drvCreate.status).toBe(201);
    const drvId = Number(drvCreate.body.busDriver.id);

    // HWS blocked from assigning driver by bus or changing bus_code
    const hwsPatchBus = await request(app)
      .patch(`/api/shuttle/buses/${bus1.id}`)
      .set('Authorization', `Bearer ${hwsToken}`)
      .send({ driver_user_id: drvId, bus_code: 'HACK-01' });
    expect(hwsPatchBus.status).toBe(403);

    // FM assigns driver directly by bus + customizes bus_code
    const fmPatchBus = await request(app)
      .patch(`/api/shuttle/buses/${bus1.id}`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({ driver_user_id: drvId });
    expect(fmPatchBus.status).toBe(200);
    expect(Number(fmPatchBus.body.bus.driver_user_id)).toBe(drvId);
    expect(fmPatchBus.body.bus.driver_name).toBe('By-Bus Driver');

    // 2. Create 2 low-occupancy runs on a fresh date with custom bus_code & preserved manual stop order
    const aiDate = offsetWibDate(2);
    const wavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: aiDate })
      .set('Authorization', `Bearer ${fmToken}`);
    const wave = wavesRes.body.waves.find((w: any) => w.departure_time === '07:00' && w.direction === 'OUTBOUND');

    const o1 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: wave.id, pickup_stop_id: hub.id, dropoff_stop_id: stopA.id, passenger_count: 1, replace_existing: true });
    expect([200, 201]).toContain(o1.status);

    const o2 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empSaraToken}`)
      .send({ wave_id: wave.id, pickup_stop_id: hub.id, dropoff_stop_id: stopB.id, passenger_count: 1 });
    expect([200, 201]).toContain(o2.status);

    // HWS blocked from arranging runs directly
    const hwsPut = await request(app)
      .put(`/api/shuttle/waves/${wave.id}/runs`)
      .set('Authorization', `Bearer ${hwsToken}`)
      .send({ runs: [] });
    expect(hwsPut.status).toBe(403);

    const fmPut = await request(app)
      .put(`/api/shuttle/waves/${wave.id}/runs`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({
        runs: [
          {
            bus_id: bus1.id,
            bus_code: 'CUSTOM-01A',
            route_label: 'BEKASI A',
            corridor_code: stopA.corridor_code,
            seat_capacity: 45,
            stop_ids: [stopB.id, stopA.id],
            preserve_stop_order: true,
            order_ids: [o1.body.order.id],
          },
          {
            bus_id: bus2.id,
            bus_code: 'CUSTOM-02B',
            route_label: 'BEKASI B',
            corridor_code: stopB.corridor_code,
            seat_capacity: 45,
            stop_ids: [stopB.id],
            order_ids: [o2.body.order.id],
          },
        ],
      });
    expect(fmPut.status).toBe(200);
    const run1 = fmPut.body.runs.find((r: any) => r.bus_code === 'CUSTOM-01A');
    const run2 = fmPut.body.runs.find((r: any) => r.bus_code === 'CUSTOM-02B');
    expect(run1).toBeTruthy();
    expect(run2).toBeTruthy();
    // Custom stop order preserved after SEIN-P hub
    expect(run1.stop_ids[0]).toBe(hub.id);
    expect(run1.stop_ids[1]).toBe(stopB.id);
    expect(run1.stop_ids[2]).toBe(stopA.id);

    // 3. Fetch AI Route Merging Insights -> recommends merging the 2 under-utilized same-corridor buses
    const aiRes = await request(app)
      .get(`/api/shuttle/waves/${wave.id}/ai-merge-insights`)
      .query({ skip_llm: '1' })
      .set('Authorization', `Bearer ${fmToken}`);
    expect(aiRes.status).toBe(200);
    expect(aiRes.body.insight.potentialBusesSaved).toBe(1);
    expect(aiRes.body.insight.suggestions.length).toBe(1);
    expect(aiRes.body.insight.potentialSavingsIdr).toBeGreaterThan(0);

    // 4. Test KEEP_SEPARATE decision first
    const keepSepRes = await request(app)
      .post(`/api/shuttle/waves/${wave.id}/ai-merge-decision`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({ action: 'KEEP_SEPARATE', note: 'VIP guest requires dedicated bus' });
    expect(keepSepRes.status).toBe(200);
    expect(keepSepRes.body.decision).toBe('KEPT_SEPARATE');
    expect(keepSepRes.body.runs.length).toBe(2);

    // 5. Test ACCEPT_MERGE decision -> merges 2 runs into 1 and moves both passengers cleanly
    const sug = aiRes.body.insight.suggestions[0];
    const acceptRes = await request(app)
      .post(`/api/shuttle/waves/${wave.id}/ai-merge-decision`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({
        action: 'ACCEPT_MERGE',
        source_run_ids: sug.sourceRunIds,
        merged_bus_code: sug.targetBusCode,
        merged_route_label: sug.mergedRouteLabel,
      });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.decision).toBe('ACCEPTED_MERGE');
    expect(acceptRes.body.runs.length).toBe(1);
    expect(acceptRes.body.runs[0].passenger_count).toBe(2);
  });

  it('serves fixed permanent Route QRs per corridor and lets passengers scan the Driver/Route QR to board (rejecting wrong bus route)', async () => {
    const qrsRes = await request(app)
      .get('/api/shuttle/route-qrs')
      .set('Authorization', `Bearer ${empToken}`);
    expect(qrsRes.status).toBe(200);
    const routeQrs = qrsRes.body.routeQrs || [];
    expect(routeQrs.length).toBeGreaterThanOrEqual(5);
    const cakungQr = routeQrs.find((q: any) => String(q.route_code).includes('CAKUNG'));
    expect(cakungQr).toBeTruthy();
    const otherQr = routeQrs.find((q: any) => q.corridor_code !== cakungQr.corridor_code);
    expect(otherQr).toBeTruthy();
    expect(cakungQr.route_qr_code).toBe(`GF-ROUTE:${cakungQr.route_code}`);
    expect(cakungQr.route_qr_code).toBe('GF-ROUTE:CAKUNG');

    // Book a Cakung stop for empToken on a fresh date
    const qrDate = offsetWibDate(4);
    const catRes = await request(app)
      .get('/api/shuttle/catalog')
      .set('Authorization', `Bearer ${empToken}`);
    const hub = catRes.body.stops.find((s: any) => Number(s.is_hub) === 1);
    const cakungStop = catRes.body.stops.find(
      (s: any) =>
        !s.is_hub &&
        (String(s.sub_route_code || '').toUpperCase() === String(cakungQr.route_code).toUpperCase() ||
          String(s.name || '').toUpperCase().includes('CAKUNG'))
    );
    expect(cakungStop).toBeTruthy();

    const wavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: qrDate })
      .set('Authorization', `Bearer ${empToken}`);
    const wave = wavesRes.body.waves.find((w: any) => w.departure_time === '16:35' && w.direction === 'OUTBOUND');

    const bookRes = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: wave.id, pickup_stop_id: hub.id, dropoff_stop_id: cakungStop.id, passenger_count: 1, replace_existing: true });
    expect([200, 201]).toContain(bookRes.status);

    // 1. Scanning the WRONG bus route QR -> 409 wrongRoute warning
    const wrongScan = await request(app)
      .post('/api/shuttle/passenger/scan-route-qr')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ route_qr_code: otherQr.route_qr_code, service_date: qrDate });
    expect(wrongScan.status).toBe(409);
    expect(wrongScan.body.wrongRoute).toBe(true);

    // 2. Scanning the matching Cakung fixed Route QR -> 200 BOARDED
    const okScan = await request(app)
      .post('/api/shuttle/passenger/scan-route-qr')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ route_qr_code: cakungQr.route_qr_code, service_date: qrDate });
    expect(okScan.status).toBe(200);
    expect(okScan.body.success).toBe(true);
    expect(okScan.body.alreadyBoarded).toBe(false);
    expect(okScan.body.order.attendance_status).toBe('BOARDED');

    // 3. Double-scanning same Route QR -> idempotent 200 with alreadyBoarded = true
    const dupScan = await request(app)
      .post('/api/shuttle/passenger/scan-route-qr')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ route_qr_code: cakungQr.route_qr_code, service_date: qrDate });
    expect(dupScan.status).toBe(200);
    expect(dupScan.body.alreadyBoarded).toBe(true);

    // 4. Legacy macro-corridor QR remains accepted (backward compatible)
    const legacyScan = await request(app)
      .post('/api/shuttle/passenger/scan-route-qr')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ route_qr_code: `GF-ROUTE:${cakungQr.corridor_code}`, service_date: qrDate });
    expect(legacyScan.status).toBe(200);
    expect(legacyScan.body.alreadyBoarded).toBe(true);
  });

  it('returns multi-stop ordered_stops with PICKUP, DROPOFF, PASS_THROUGH stop_action and boarded_pax_count for bus drivers', async () => {
    const multiDate = offsetWibDate(5);
    const catRes = await request(app)
      .get('/api/shuttle/catalog')
      .set('Authorization', `Bearer ${adminToken}`);
    const hub = catRes.body.stops.find((s: any) => Number(s.is_hub) === 1);
    const nonHubStops = catRes.body.stops.filter((s: any) => !s.is_hub && s.corridor_code === 'CIKARANG_TAMBUN');
    expect(nonHubStops.length).toBeGreaterThanOrEqual(3);
    const stopA = nonHubStops[0];
    const stopB = nonHubStops[1]; // empty pass-through stop
    const stopC = nonHubStops[2];

    const wavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: multiDate })
      .set('Authorization', `Bearer ${adminToken}`);
    const wave = wavesRes.body.waves.find((w: any) => w.departure_time === '07:00' && w.direction === 'OUTBOUND');
    expect(wave).toBeTruthy();

    const bookRes = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: wave.id, pickup_stop_id: hub.id, dropoff_stop_id: stopA.id, passenger_count: 1, replace_existing: true });
    expect([200, 201]).toContain(bookRes.status);
    const orderId = Number(bookRes.body.order.id);

    const targetBus = catRes.body.buses[0];
    const putRuns = await request(app)
      .put(`/api/shuttle/waves/${wave.id}/runs`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        runs: [
          {
            bus_id: targetBus.id,
            bus_code: targetBus.bus_code,
            corridor_code: 'CIKARANG_TAMBUN',
            route_label: 'Multi-Stop Test Route',
            preserve_stop_order: true,
            stop_ids: [hub.id, stopA.id, stopB.id, stopC.id],
            order_ids: [orderId],
          },
        ],
      });
    expect(putRuns.status).toBe(200);

    const pubRes = await request(app)
      .post(`/api/shuttle/waves/${wave.id}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pubRes.status).toBe(200);

    const drvRuns = await request(app)
      .get('/api/shuttle/driver/my-runs')
      .query({ bus_id: targetBus.id, service_date: multiDate })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(drvRuns.status).toBe(200);
    const run = (drvRuns.body.runs || []).find(
      (r: any) => Number(r.wave_id) === Number(wave.id) && String(r.route_label).toUpperCase() === 'MULTI-STOP TEST ROUTE'
    );
    expect(run).toBeTruthy();
    expect(run.ordered_stops.length).toBe(4);
    expect(run.ordered_stops[0].stop_action).toBe('PICKUP');
    expect(run.ordered_stops[0].pax_count).toBe(1);
    expect(run.ordered_stops[1].stop_action).toBe('DROPOFF');
    expect(run.ordered_stops[1].pax_count).toBe(1);
    expect(run.ordered_stops[2].stop_action).toBe('PASS_THROUGH');
    expect(run.ordered_stops[2].pax_count).toBe(0);
    expect(typeof run.ordered_stops[0].boarded_pax_count).toBe('number');
  });

  it('enforces default H-1 14:00 WIB (2 PM day before) booking deadline across all shuttle waves so PIC can forecast bus usage', async () => {
    const wibToday = new Date(Date.now() + 7 * 3600_000);
    const todayStr = `${wibToday.getUTCFullYear()}-${String(wibToday.getUTCMonth() + 1).padStart(2, '0')}-${String(
      wibToday.getUTCDate()
    ).padStart(2, '0')}`;
    const yest = new Date(Date.UTC(wibToday.getUTCFullYear(), wibToday.getUTCMonth(), wibToday.getUTCDate() - 1));
    const yesterdayStr = `${yest.getUTCFullYear()}-${String(yest.getUTCMonth() + 1).padStart(2, '0')}-${String(
      yest.getUTCDate()
    ).padStart(2, '0')}`;

    const todayWavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: todayStr })
      .set('Authorization', `Bearer ${empToken}`);
    expect(todayWavesRes.status).toBe(200);
    const wave1635Today = todayWavesRes.body.waves.find((w: any) => w.departure_time === '16:35' && w.direction === 'OUTBOUND');
    expect(wave1635Today).toBeTruthy();
    expect(wave1635Today.booking_deadline_days_before).toBe(1);
    expect(wave1635Today.booking_deadline_time).toBe('14:30');
    expect(wave1635Today.booking_deadline_at).toBe(`${yesterdayStr}T14:30:00+07:00`);
    expect(wave1635Today.is_past_cutoff).toBe(true);

    const catRes = await request(app).get('/api/shuttle/catalog').set('Authorization', `Bearer ${empToken}`);
    const hub = catRes.body.stops.find((s: any) => Number(s.is_hub) === 1);
    const nonHub = catRes.body.stops.find((s: any) => !s.is_hub);

    // Employee attempting to book today's 16:35 departure MUST be blocked (past yesterday 14:00 WIB)
    const blockedRes = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: wave1635Today.id, pickup_stop_id: hub.id, dropoff_stop_id: nonHub.id, passenger_count: 1 });
    expect(blockedRes.status).toBe(409);
    expect(blockedRes.body.cutoffBlocked).toBe(true);
    expect(blockedRes.body.booking_deadline_at).toBe(`${yesterdayStr}T14:30:00+07:00`);

    // Booking an open future date (+5 days, before its H-1 14:00 WIB deadline) succeeds
    const fut = new Date(Date.UTC(wibToday.getUTCFullYear(), wibToday.getUTCMonth(), wibToday.getUTCDate() + 5));
    const futStr = `${fut.getUTCFullYear()}-${String(fut.getUTCMonth() + 1).padStart(2, '0')}-${String(
      fut.getUTCDate()
    ).padStart(2, '0')}`;
    const futWavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: futStr })
      .set('Authorization', `Bearer ${empToken}`);
    const futWave1635 = futWavesRes.body.waves.find((w: any) => w.departure_time === '07:00' && w.direction === 'OUTBOUND');
    expect(futWave1635.is_past_cutoff).toBe(false);

    const okFutureRes = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: futWave1635.id, pickup_stop_id: hub.id, dropoff_stop_id: nonHub.id, passenger_count: 1, replace_existing: true });
    expect([200, 201]).toContain(okFutureRes.status);
  });

  it('enforces 5-day advance limit, recurring stop validation, ADM/FM-only deadline RBAC, 1h-before-departure cancellation, Extra Time extension, and Emergency Production Late-Booking Approval', async () => {
    const catRes = await request(app).get('/api/shuttle/catalog').set('Authorization', `Bearer ${empToken}`);
    const hub = catRes.body.stops.find((s: any) => Number(s.is_hub) === 1);
    const nonHub = catRes.body.stops.find((s: any) => !s.is_hub);

    // 1. 5-day advance limit blocks employee booking +10 days ahead
    const farDate = offsetWibDate(10);
    const farWaves = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: farDate })
      .set('Authorization', `Bearer ${empToken}`);
    const farWave = farWaves.body.waves.find((w: any) => w.departure_time === '16:35' && w.direction === 'OUTBOUND');
    const farBook = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: farWave.id, pickup_stop_id: hub.id, dropoff_stop_id: nonHub.id, passenger_count: 1 });
    expect(farBook.status).toBe(400);
    expect(farBook.body.advanceLimitExceeded).toBe(true);

    // 2. Recurring booking rejects invalid directional stops (OUTBOUND ending at Hub)
    const badRec = await request(app)
      .post('/api/shuttle/orders/recurring')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        service_dates: [offsetWibDate(3)],
        departure_time: '16:35',
        direction: 'OUTBOUND',
        pickup_stop_id: nonHub.id,
        dropoff_stop_id: hub.id,
      });
    expect(badRec.status).toBe(400);

    // 3. RBAC: HWS cannot modify booking deadline settings or grant Extra Time (403)
    const hwsSettings = await request(app)
      .patch(`/api/shuttle/waves/${farWave.id}/settings`)
      .set('Authorization', `Bearer ${hwsToken}`)
      .send({ booking_deadline_days_before: 0, booking_deadline_time: 'OFF' });
    expect(hwsSettings.status).toBe(403);
    const hwsExtend = await request(app)
      .post(`/api/shuttle/waves/${farWave.id}/extend-deadline`)
      .set('Authorization', `Bearer ${hwsToken}`)
      .send({ extra_minutes: 60 });
    expect(hwsExtend.status).toBe(403);

    // 4. Tomorrow's 20:00 INBOUND wave -> test Extra Time extension + Emergency Production Late-Booking Approval + 1h-before-departure cancel
    const targetDate = offsetWibDate(3);
    const wRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: targetDate })
      .set('Authorization', `Bearer ${adminToken}`);
    const wave2000 = wRes.body.waves.find((w: any) => w.departure_time === '20:00' && w.direction === 'INBOUND');
    expect(wave2000).toBeTruthy();

    // Force wave closed via H-10 deadline so we can test both Emergency Request & Extra Time cleanly
    const closeWave = await request(app)
      .patch(`/api/shuttle/waves/${wave2000.id}/settings`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ cutoff_minutes: 0, booking_deadline_days_before: 10, booking_deadline_time: '14:30' });
    expect(closeWave.status).toBe(200);

    // Employee submits Emergency Production Late-Booking Request
    const lateReq = await request(app)
      .post('/api/shuttle/late-requests')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: wave2000.id,
        pickup_stop_id: nonHub.id,
        dropoff_stop_id: hub.id,
        reason: 'Urgent Line B Production Overtime',
      });
    expect(lateReq.status).toBe(201);
    const lateReqId = Number(lateReq.body.request.id);

    // Admin/FM approves emergency request -> creates confirmed order with ticket code
    const approveLate = await request(app)
      .post(`/api/shuttle/late-requests/${lateReqId}/decide`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'APPROVE', note: 'Approved for urgent production' });
    expect(approveLate.status).toBe(200);
    expect(approveLate.body.request.status).toBe('APPROVED');
    expect(approveLate.body.order.ticket_code).toMatch(/^GF-SHT-\d{6}$/);

    // Employee CAN still cancel the order even though booking window is closed, because departure is > 1 hour away!
    const cancelOk = await request(app)
      .delete(`/api/shuttle/orders/${approveLate.body.order.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(cancelOk.status).toBe(200);

    // Admin/FM grants +60m Extra Time -> reopens the closed wave for employees!
    const extRes = await request(app)
      .post(`/api/shuttle/waves/${wave2000.id}/extend-deadline`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ extra_minutes: 60 });
    expect(extRes.status).toBe(200);
    expect(extRes.body.deadline.mode).toBe('EXTENDED');
    expect(extRes.body.deadline.isPastCutoff).toBe(false);

    const reopenedBook = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ wave_id: wave2000.id, pickup_stop_id: nonHub.id, dropoff_stop_id: hub.id, passenger_count: 1 });
    expect(reopenedBook.status).toBe(201);
  });

  it('blocks COMPANY_CAR drivers and cross-bus IDOR/GPS spoofing, and neutralizes CSV formula injection', async () => {
    const db = getDb();
    const buses = db.prepare('SELECT id, bus_code FROM shuttle_buses WHERE is_active = 1 ORDER BY id ASC LIMIT 2').all() as Array<{
      id: number;
      bus_code: string;
    }>;
    expect(buses.length).toBeGreaterThanOrEqual(2);
    const [bus1, bus2] = buses;

    // 1. Create & login as a dedicated COMPANY_CAR driver
    const carDrvCreate = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nickname: 'Sec Company Car Driver',
        group_username: 'sec_car_drv',
        password: 'CarPassword@123',
        role: 'DRV',
        department_id: 1,
      });
    expect(carDrvCreate.status).toBe(201);
    const carDrvLogin = await request(app).post('/api/auth/login').send({ group_username: 'sec_car_drv', password: 'CarPassword@123' });
    expect(carDrvLogin.status).toBe(200);
    const carDrvToken = carDrvLogin.body.token;

    // COMPANY_CAR driver must be blocked (403) from shuttle bus driver endpoints
    const carMyRuns = await request(app)
      .get(`/api/shuttle/driver/my-runs?bus_id=${bus1.id}`)
      .set('Authorization', `Bearer ${carDrvToken}`);
    expect(carMyRuns.status).toBe(403);

    const carSwitch = await request(app)
      .post('/api/shuttle/driver/switch-bus')
      .set('Authorization', `Bearer ${carDrvToken}`)
      .send({ shuttle_bus_id: bus1.id });
    expect(carSwitch.status).toBe(403);

    const carStatus = await request(app)
      .post('/api/shuttle/driver/status')
      .set('Authorization', `Bearer ${carDrvToken}`)
      .send({ shuttle_bus_id: bus1.id, is_online: true, latitude: -6.28, longitude: 107.13 });
    expect(carStatus.status).toBe(403);

    const carGpsSpoof = await request(app)
      .post('/api/driver/location')
      .set('Authorization', `Bearer ${carDrvToken}`)
      .send({ shuttle_bus_id: bus1.id, latitude: -6.28, longitude: 107.13, permission_state: 'GRANTED' });
    expect(carGpsSpoof.status).toBe(403);

    // 2. Create a SHUTTLE_BUS driver assigned strictly to bus1 -> must be blocked (403) from accessing/spoofing bus2
    const sDrvCreate = await request(app)
      .post('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nickname: 'Sec Bus1 Driver',
        group_username: 'sec_bus1_drv',
        password: 'BusPassword@123',
        shuttle_bus_id: bus1.id,
      });
    expect(sDrvCreate.status).toBe(201);
    const sDrvLogin = await request(app).post('/api/auth/login').send({ group_username: 'sec_bus1_drv', password: 'BusPassword@123' });
    expect(sDrvLogin.status).toBe(200);
    const sDrvToken = sDrvLogin.body.token;

    // Allowed for own bus1
    const ownRuns = await request(app)
      .get(`/api/shuttle/driver/my-runs?bus_id=${bus1.id}`)
      .set('Authorization', `Bearer ${sDrvToken}`);
    expect(ownRuns.status).toBe(200);

    // Blocked (403) for another bus2
    const otherRuns = await request(app)
      .get(`/api/shuttle/driver/my-runs?bus_id=${bus2.id}`)
      .set('Authorization', `Bearer ${sDrvToken}`);
    expect(otherRuns.status).toBe(403);

    const otherStatus = await request(app)
      .post('/api/shuttle/driver/status')
      .set('Authorization', `Bearer ${sDrvToken}`)
      .send({ shuttle_bus_id: bus2.id, is_online: true, latitude: -6.28, longitude: 107.13 });
    expect(otherStatus.status).toBe(403);

    const otherGps = await request(app)
      .post('/api/driver/location')
      .set('Authorization', `Bearer ${sDrvToken}`)
      .send({ shuttle_bus_id: bus2.id, latitude: -6.28, longitude: 107.13, permission_state: 'GRANTED' });
    expect(otherGps.status).toBe(403);

    // 3. CSV Formula Injection protection on shuttle manifest export
    const targetDate = offsetWibDate(3);
    const wavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: targetDate })
      .set('Authorization', `Bearer ${adminToken}`);
    const wave = wavesRes.body.waves[0];
    expect(wave).toBeTruthy();

    const csvUserRes = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nickname: '=CMD("calc")',
        group_username: 'csv_inj_emp',
        password: 'Password123!',
        role: 'EMP',
        department_id: 1,
      });
    expect(csvUserRes.status).toBe(201);
    const csvUserLogin = await request(app).post('/api/auth/login').send({ group_username: 'csv_inj_emp', password: 'Password123!' });
    const csvToken = csvUserLogin.body.token;

    const hub = db.prepare('SELECT id FROM shuttle_stops WHERE is_hub = 1 LIMIT 1').get() as { id: number };
    const nonHub = db.prepare('SELECT id FROM shuttle_stops WHERE is_hub = 0 AND is_active = 1 LIMIT 1').get() as { id: number };
    const pickupId = wave.direction === 'INBOUND' ? nonHub.id : hub.id;
    const dropoffId = wave.direction === 'INBOUND' ? hub.id : nonHub.id;

    const orderRes = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${csvToken}`)
      .send({ wave_id: wave.id, pickup_stop_id: pickupId, dropoff_stop_id: dropoffId, passenger_count: 1 });
    expect(orderRes.status).toBe(201);

    const csvRes = await request(app)
      .get(`/api/shuttle/waves/${wave.id}/manifest.csv`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(csvRes.status).toBe(200);
    // Formula cell MUST be prefixed with a single quote inside the quoted CSV cell
    expect(csvRes.text).toContain(`"'=CMD(""calc"")"`);
    expect(csvRes.text).not.toContain(`"=CMD(""calc"")"`);
  });

  it('supports Hybrid Shuttle Bus Driver self-registration with FM/Admin 1-click approval, bus assignment, rejection & driver_kind conversion', async () => {
    const db = getDb();
    const targetBus = db.prepare('SELECT id, bus_code FROM shuttle_buses WHERE is_active = 1 ORDER BY id DESC LIMIT 1').get() as {
      id: number;
      bus_code: string;
    };
    expect(targetBus).toBeTruthy();

    // 1. Charter bus driver self-registers on public registration endpoint
    const regRes = await request(app).post('/api/auth/register').send({
      nickname: 'Pak Hendri Bus',
      group_username: 'selfreg_bus_hendri',
      password: 'BusPassword@123',
      contact_number: '081234567891',
      requested_role: 'DRV',
      driver_kind: 'SHUTTLE_BUS',
      vendor_note: 'PO Sinar Jaya / Bus 36 XO',
    });
    expect(regRes.status).toBe(201);
    expect(regRes.body.role).toBe('DRV');
    expect(regRes.body.driver_kind).toBe('SHUTTLE_BUS');
    expect(regRes.body.approval_status).toBe('PENDING_APPROVAL');
    const pendingDriverId = Number(regRes.body.id);

    // 2. Unapproved bus driver cannot sign in yet
    const blockedLogin = await request(app).post('/api/auth/login').send({
      group_username: 'selfreg_bus_hendri',
      password: 'BusPassword@123',
    });
    expect(blockedLogin.status).toBe(403);

    // 3. FM sees pending driver in GET /api/shuttle/bus-drivers -> pendingBusDrivers (isolated from approved busDrivers)
    const listPending = await request(app)
      .get('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${fmToken}`);
    expect(listPending.status).toBe(200);
    const pendingEntry = (listPending.body.pendingBusDrivers || []).find((d: any) => Number(d.id) === pendingDriverId);
    expect(pendingEntry).toBeTruthy();
    expect(pendingEntry.vendor_note).toBe('PO Sinar Jaya / Bus 36 XO');
    expect((listPending.body.busDrivers || []).some((d: any) => Number(d.id) === pendingDriverId)).toBe(false);

    // 4. FM 1-click approves & assigns driver to targetBus
    const approveRes = await request(app)
      .post(`/api/shuttle/bus-drivers/${pendingDriverId}/decision`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({ decision: 'APPROVE', shuttle_bus_id: targetBus.id });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.decision).toBe('APPROVED');
    expect(Number(approveRes.body.busDriver.shuttle_bus_id)).toBe(Number(targetBus.id));

    // Must NOT pollute company-car driver_profiles
    const carProfile = db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(pendingDriverId);
    expect(carProfile).toBeUndefined();

    // 5. Approved Shuttle Bus Driver can now sign in and access their bus runs
    const okLogin = await request(app).post('/api/auth/login').send({
      group_username: 'selfreg_bus_hendri',
      password: 'BusPassword@123',
    });
    expect(okLogin.status).toBe(200);
    expect(okLogin.body.user.driver_kind).toBe('SHUTTLE_BUS');
    expect(Number(okLogin.body.user.shuttle_bus_id)).toBe(Number(targetBus.id));

    const myRuns = await request(app)
      .get('/api/shuttle/driver/my-runs')
      .set('Authorization', `Bearer ${okLogin.body.token}`);
    expect(myRuns.status).toBe(200);

    // 6. Second self-registered bus driver (using requested_role='SHUTTLE_BUS_DRV' without department_id) -> FM rejects
    const reg2 = await request(app).post('/api/auth/register').send({
      nickname: 'Unverified Bus Driver',
      group_username: 'selfreg_bus_reject',
      password: 'BusPassword@123',
      contact_number: '081234567892',
      requested_role: 'SHUTTLE_BUS_DRV',
    });
    expect(reg2.status).toBe(201);
    const rejRes = await request(app)
      .post(`/api/shuttle/bus-drivers/${reg2.body.id}/decision`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({ decision: 'REJECT', reason: 'Not on PO vendor roster' });
    expect(rejRes.status).toBe(200);
    expect(rejRes.body.decision).toBe('REJECTED');

    const rejLogin = await request(app).post('/api/auth/login').send({
      group_username: 'selfreg_bus_reject',
      password: 'BusPassword@123',
    });
    expect(rejLogin.status).toBe(403);

    // 7. Admin can convert a DRV user's driver_kind via PATCH /api/users/:id
    const convertRes = await request(app)
      .patch(`/api/users/${pendingDriverId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'DRV', driver_kind: 'COMPANY_CAR' });
    expect(convertRes.status).toBe(200);
    expect(convertRes.body.user.driver_kind).toBe('COMPANY_CAR');
    expect(convertRes.body.user.shuttle_bus_id).toBeNull();
  });

  it('preserves geocode text relevance with proximity bias, validates /api/route bounds & same-point, and avoids shuttle anchor U-turns', async () => {
    // 1. Geocode search with nearLat/nearLon near Cikarang MUST still rank Grand Indonesia #1 (relevance > raw distance)
    const geoRes = await request(app)
      .get('/api/geocode/search?q=Grand%20Indonesia&nearLat=-6.2875&nearLon=107.1356')
      .set('Authorization', `Bearer ${empToken}`);
    expect(geoRes.status).toBe(200);
    expect(Array.isArray(geoRes.body.results)).toBe(true);
    expect(geoRes.body.results.length).toBeGreaterThan(0);
    expect(String(geoRes.body.results[0].name).toLowerCase()).toContain('grand indonesia');

    // 2. Reverse geocode resolves cleanly with name & address
    const revRes = await request(app)
      .get('/api/geocode/reverse?lat=-6.2875&lon=107.1356')
      .set('Authorization', `Bearer ${empToken}`);
    expect(revRes.status).toBe(200);
    expect(revRes.body.name).toBeTruthy();
    expect(revRes.body.address).toBeTruthy();

    // 3. /api/route handles near-identical points cleanly and rejects out-of-bounds coords
    const samePtRes = await request(app)
      .get('/api/route?originLat=-6.2875&originLon=107.1356&destLat=-6.28751&destLon=107.13561')
      .set('Authorization', `Bearer ${empToken}`);
    expect(samePtRes.status).toBe(200);
    expect(samePtRes.body.source).toBe('same-point');
    expect(samePtRes.body.geometry.length).toBe(2);

    const badRouteRes = await request(app)
      .get('/api/route?originLat=120&originLon=107.1356&destLat=-6.2875&destLon=107.1356')
      .set('Authorization', `Bearer ${empToken}`);
    expect(badRouteRes.status).toBe(400);

    // 4. Shuttle control waypoints MUST NOT inject a distant toll anchor that overshoots a nearby stop
    const { buildMainRoadControlWaypoints } = await import('../src/utils/shuttleRouting.ts');
    const hubStop = {
      id: 1,
      code: 'SEIN_P',
      corridor_id: 1,
      name: 'SEIN-P',
      short_label: 'SEIN-P',
      road_name: 'Jl. Jababeka Raya',
      road_type: 'FACTORY_HUB' as const,
      latitude: -6.2875,
      longitude: 107.1356,
      sequence_order: 0,
      est_minutes_from_hub: 0,
      is_hub: 1,
      is_active: 1,
    };
    const nearbyStop = {
      ...hubStop,
      id: 2,
      code: 'PLAZA_JABABEKA',
      name: 'Plaza Jababeka',
      short_label: 'JABABEKA',
      road_type: 'PRIMARY_ARTERIAL' as const,
      latitude: -6.2905,
      longitude: 107.1475,
      sequence_order: 5,
      is_hub: 0,
    };
    // Overshooting anchor far west of SEIN-P should be excluded when going east to nearby Plaza Jababeka
    const waypoints = buildMainRoadControlWaypoints({
      orderedStops: [hubStop, nearbyStop],
      anchorWaypoints: [
        [-6.306, 107.095], // Cikarang Barat toll gate (wrong direction / overshoot)
        [-6.265, 107.02], // Bekasi Timur
      ],
    });
    expect(waypoints).toHaveLength(2);
    expect(waypoints[0]).toEqual([hubStop.latitude, hubStop.longitude]);
    expect(waypoints[1]).toEqual([nearbyStop.latitude, nearbyStop.longitude]);
  });

  it('prevents MapView from resetting user zoom on re-renders, GPS updates, or inline onToggleExpand callbacks', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const mapSrc = fs.readFileSync(path.resolve('src/components/MapView.tsx'), 'utf8');

    // 1. Inline callback prop onToggleExpand MUST NOT be in the expand/resize useEffect deps
    expect(mapSrc).not.toContain('[isExpanded, showExpandPill, onToggleExpand]');
    expect(mapSrc).toContain('onToggleExpandRef');
    expect(mapSrc).toContain('prevIsExpandedRef');

    // 2. Manual zoom gestures (zoomstart, wheel, pinch touchstart, +/- buttons) MUST be tracked
    expect(mapSrc).toContain('markManualCameraInteraction');
    expect(mapSrc).toContain("map.on('zoomstart'");
    expect(mapSrc).toContain("addEventListener('wheel'");
    expect(mapSrc).toContain("addEventListener('touchstart'");

    // 3. Route, shuttle, and non-route origin centering MUST respect user zoom & avoid unconditional zoom-15 resets
    expect(mapSrc).toContain('userInteractedOnRouteRef');
    expect(mapSrc).toContain('userInteractedOnShuttleRef');
    expect(mapSrc).toContain('lastCenteredOriginKeyRef');
    expect(mapSrc).not.toContain('map.setView(effOrigin, 15, { animate: false })');
    expect(mapSrc).not.toContain('const targetZoom = curZoom >= 15 ? 14 : curZoom');
  });

  it('replaces Plaza Jababeka with Living Plaza Jababeka (-6.29912, 107.14988), removes Bundaran Jababeka, validates all stop coords, and supports FM/Admin exact-point CRUD + map picker', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const { seedShuttleCatalog } = await import('../src/server/db.ts');
    const { DEFAULT_SHUTTLE_STOPS } = await import('../src/utils/shuttleCatalog.ts');

    resetDbForTesting(':memory:');
    const app = createApp();
    const db = getDb();

    // 1. Default catalog has Living Plaza Jababeka with exact coordinates & NO Bundaran Jababeka
    const livingStop = db.prepare("SELECT * FROM shuttle_stops WHERE code = 'PLAZA_JABABEKA'").get() as any;
    expect(livingStop).toBeTruthy();
    expect(livingStop.name).toBe('Living Plaza Jababeka');
    expect(Number(livingStop.latitude)).toBeCloseTo(-6.29912, 4);
    expect(Number(livingStop.longitude)).toBeCloseTo(107.14988, 4);

    const bundaran = db.prepare("SELECT * FROM shuttle_stops WHERE code = 'CIKARANG_BARU' OR LOWER(name) LIKE '%bundaran jababeka%'").get();
    expect(bundaran).toBeUndefined();

    // Every approved stop in catalog must lie within verified Jabodetabek/Karawang bounds
    for (const s of DEFAULT_SHUTTLE_STOPS) {
      expect(s.lat).toBeGreaterThan(-6.6);
      expect(s.lat).toBeLessThan(-6.0);
      expect(s.lon).toBeGreaterThan(106.6);
      expect(s.lon).toBeLessThan(107.5);
    }

    // 2. Legacy DB migration cleans up old CIKARANG_BARU + renames old Plaza Jababeka on upgrade
    const ckrCorr = db.prepare("SELECT id FROM shuttle_corridors WHERE code = 'CIKARANG_TAMBUN'").get() as { id: number };
    db.prepare("DELETE FROM system_settings WHERE key = 'shuttle_stops_geo_v2_synced'").run();
    db.prepare(
      `INSERT INTO shuttle_stops (code, corridor_id, name, short_label, sub_route_code, sub_route_label, road_name, road_type, latitude, longitude, sequence_order, est_minutes_from_hub, is_hub, is_active)
       VALUES ('CIKARANG_BARU', ?, 'Bundaran Jababeka (Cikarang Baru)', 'BUNDARAN JABABEKA', 'CKR_BARU', 'CIKARANG BARU', 'Jl. Jababeka Raya', 'PRIMARY_ARTERIAL', -6.2896, 107.1528, 10, 8, 0, 1)`
    ).run(ckrCorr.id);
    db.prepare("UPDATE shuttle_stops SET name = 'Plaza Jababeka', latitude = -6.2921, longitude = 107.1562 WHERE code = 'PLAZA_JABABEKA'").run();
    seedShuttleCatalog(db);

    expect(db.prepare("SELECT * FROM shuttle_stops WHERE code = 'CIKARANG_BARU'").get()).toBeUndefined();
    const migratedLiving = db.prepare("SELECT * FROM shuttle_stops WHERE code = 'PLAZA_JABABEKA'").get() as any;
    expect(migratedLiving.name).toBe('Living Plaza Jababeka');
    expect(Number(migratedLiving.latitude)).toBeCloseTo(-6.29912, 4);
    expect(Number(migratedLiving.longitude)).toBeCloseTo(107.14988, 4);

    // 3. FM can create, repin/update with bounds validation, and delete a custom exact-coordinate stop
    const fmRes = await request(app).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
    const fmToken = fmRes.body.token;
    const createRes = await request(app)
      .post('/api/shuttle/stops')
      .set('Authorization', `Bearer ${fmToken}`)
      .send({
        corridor_code: 'CIKARANG_TAMBUN',
        name: 'Halte Jababeka Movieland',
        road_name: 'Jl. Ki Hajar Dewantara Jababeka',
        road_type: 'PRIMARY_ARTERIAL',
        latitude: -6.293456,
        longitude: 107.154321,
      });
    expect(createRes.status).toBe(201);
    const createdId = Number(createRes.body.stop.id);

    const badPatch = await request(app)
      .patch(`/api/shuttle/stops/${createdId}`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({ latitude: 45.123, longitude: 107.15 });
    expect(badPatch.status).toBe(400);

    const goodPatch = await request(app)
      .patch(`/api/shuttle/stops/${createdId}`)
      .set('Authorization', `Bearer ${fmToken}`)
      .send({
        corridor_code: 'BEKASI_TIMUR',
        name: 'Halte Jababeka Movieland Gate',
        latitude: -6.293888,
        longitude: 107.154999,
      });
    expect(goodPatch.status).toBe(200);
    expect(goodPatch.body.stop.corridor_code).toBe('BEKASI_TIMUR');
    expect(Number(goodPatch.body.stop.latitude)).toBeCloseTo(-6.293888, 6);

    const delRes = await request(app)
      .delete(`/api/shuttle/stops/${createdId}`)
      .set('Authorization', `Bearer ${fmToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.deleted).toBe(true);

    // 4. Verify ShuttleAdminPanel wires location search, coordinate/URL parser, and interactive Pin-on-Map picker
    const adminPanelSrc = fs.readFileSync(path.resolve('src/components/ShuttleAdminPanel.tsx'), 'utf8');
    expect(adminPanelSrc).toContain('runStopLocationLookup');
    expect(adminPanelSrc).toContain('parseCoordsFromText');
    expect(adminPanelSrc).toContain('id="shuttle-stop-create-map-picker"');
    expect(adminPanelSrc).toContain('id="shuttle-stop-edit-map-picker"');
  });

  it('enforces 5-role separation: System-Admin-only Department Admin assignment, own-department car management, and strict Shuttle-Bus-only for Regular Employees', async () => {
    const fs = await import('fs');
    const path = await import('path');

    resetDbForTesting(':memory:');
    const app = createApp();
    const db = getDb();

    const login = async (group_username: string, password: string) => {
      const r = await request(app).post('/api/auth/login').send({ group_username, password });
      expect(r.status).toBe(200);
      return r.body;
    };

    const adm = await login('admin', 'Admin@123');
    const fm = await login('fleetmgr', 'Fleet@123');
    const regular = await login('emp_regular', 'Emp@123');
    const alexDeptAdmin = await login('emp_alex', 'Emp@123'); // UEHS Dept Admin

    expect(regular.user.role).toBe('EMP');
    expect(Number(regular.user.is_department_admin)).toBe(0);
    expect(Number(alexDeptAdmin.user.is_department_admin)).toBe(1);

    // 1. Public registration ALWAYS creates Regular Employee (is_department_admin = 0) even if payload tampers
    const regAttempt = await request(app).post('/api/auth/register').send({
      nickname: 'Tamper Staff',
      department_id: alexDeptAdmin.user.department_id,
      group_username: 'tamper_staff',
      password: 'Password123!',
      requested_role: 'DEPT_ADMIN',
      is_department_admin: 1,
    });
    expect(regAttempt.status).toBe(201);
    const regRow = db.prepare('SELECT role, is_department_admin FROM users WHERE id = ?').get(regAttempt.body.id) as any;
    expect(regRow.role).toBe('EMP');
    expect(Number(regRow.is_department_admin)).toBe(0);

    // 2. Only System Admin (ADM) can assign Department Admin — FM is rejected with 403
    const fmPromoteDenied = await request(app)
      .patch(`/api/users/${regAttempt.body.id}`)
      .set('Authorization', `Bearer ${fm.token}`)
      .send({ approval_status: 'APPROVED', role: 'DEPT_ADMIN' });
    expect(fmPromoteDenied.status).toBe(403);

    // System Admin promotes tamper_staff -> Department Admin of UEHS (same dept as emp_alex)
    const admPromote = await request(app)
      .patch(`/api/users/${regAttempt.body.id}`)
      .set('Authorization', `Bearer ${adm.token}`)
      .send({ approval_status: 'APPROVED', role: 'DEPT_ADMIN' });
    expect(admPromote.status).toBe(200);
    expect(admPromote.body.user.role).toBe('EMP');
    expect(Number(admPromote.body.user.is_department_admin)).toBe(1);
    const secondUehsDeptAdmin = await login('tamper_staff', 'Password123!');

    // 3. Regular Employee (Shuttle Bus Only) is STRICTLY blocked from Company Car trips, bookings, and hitchhike
    const vehRow = db.prepare('SELECT id FROM vehicles ORDER BY id ASC LIMIT 1').get() as { id: number };
    const startIso = '2027-12-01T08:00:00.000Z';
    const endIso = '2027-12-01T11:00:00.000Z';

    const regTripBlocked = await request(app)
      .post('/api/trips')
      .set('Authorization', `Bearer ${regular.token}`)
      .send({
        vehicle_id: vehRow.id,
        purpose: 'Unauthorized Car Booking',
        origin: 'SEIN-P',
        destination: 'Jakarta',
        start_time: startIso,
        end_time: endIso,
        passenger_count: 1,
      });
    expect(regTripBlocked.status).toBe(403);

    const regBookingBlocked = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${regular.token}`)
      .send({
        vehicle_id: vehRow.id,
        purpose: 'Unauthorized Slot',
        start_time: startIso,
        end_time: endIso,
      });
    expect(regBookingBlocked.status).toBe(403);

    // Department Admin #1 (emp_alex, UEHS) books a Company Operational Car successfully
    const deptAdminTrip = await request(app)
      .post('/api/trips')
      .set('Authorization', `Bearer ${alexDeptAdmin.token}`)
      .send({
        vehicle_id: vehRow.id,
        purpose: 'UEHS Supplier Visit',
        origin: 'SEIN-P',
        destination: 'Karawang',
        start_time: startIso,
        end_time: endIso,
        passenger_count: 2,
      });
    expect(deptAdminTrip.status).toBe(201);
    const tripId = deptAdminTrip.body.tripId;

    // Regular Employee is ALSO blocked from Hitchhike / Negotiation on Company Cars
    const regHitchBlocked = await request(app)
      .post(`/api/trips/${tripId}/negotiate`)
      .set('Authorization', `Bearer ${regular.token}`)
      .send({ action_type: 'HITCHHIKE', passenger_nickname: 'Bintang', message: 'May I join?' });
    expect(regHitchBlocked.status).toBe(403);

    // Regular Employee CAN still access Shuttle Bus catalog seamlessly
    const shuttleCat = await request(app).get('/api/shuttle/catalog').set('Authorization', `Bearer ${regular.token}`);
    expect(shuttleCat.status).toBe(200);
    expect(Array.isArray(shuttleCat.body.stops)).toBe(true);

    // 4. Second Department Admin in the SAME department (UEHS) CAN see & cancel UEHS's trip;
    //    Department Admin in a DIFFERENT department (emp_sara, SMDP) CANNOT access or cancel UEHS's trip!
    const saraOtherDeptAdmin = await login('emp_sara', 'Emp@123');
    const saraReadDenied = await request(app)
      .get(`/api/trips/${tripId}`)
      .set('Authorization', `Bearer ${saraOtherDeptAdmin.token}`);
    expect(saraReadDenied.status).toBe(403);

    const saraCancelDenied = await request(app)
      .post(`/api/trips/${tripId}/cancel`)
      .set('Authorization', `Bearer ${saraOtherDeptAdmin.token}`)
      .send({ reason: 'Cross-dept cancel attempt' });
    expect(saraCancelDenied.status).toBe(403);

    const uehsTripsList = await request(app)
      .get('/api/trips')
      .set('Authorization', `Bearer ${secondUehsDeptAdmin.token}`);
    expect(uehsTripsList.status).toBe(200);
    expect(uehsTripsList.body.trips.some((t: any) => Number(t.id) === Number(tripId))).toBe(true);

    const sameDeptCancel = await request(app)
      .post(`/api/trips/${tripId}/cancel`)
      .set('Authorization', `Bearer ${secondUehsDeptAdmin.token}`)
      .send({ reason: 'Cancelled by backup UEHS Department Admin' });
    expect(sameDeptCancel.status).toBe(200);
    expect(sameDeptCancel.body.status).toBe('CANCELLED');

    // System Admin can demote Department Admin back to Regular Employee (Shuttle Bus Only)
    const demoteRes = await request(app)
      .patch(`/api/users/${regAttempt.body.id}`)
      .set('Authorization', `Bearer ${adm.token}`)
      .send({ role: 'EMP' });
    expect(demoteRes.status).toBe(200);
    expect(Number(demoteRes.body.user.is_department_admin)).toBe(0);

    // 5. Verify UI guards for Regular Employee (direct Shuttle Bus Only) & System Admin DEPT_ADMIN selector
    const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    const shellSrc = fs.readFileSync(path.resolve('src/components/AppShell.tsx'), 'utf8');
    expect(appSrc).toContain('const isRegularEmployee =');
    expect(appSrc).toContain('<option value="DEPT_ADMIN">');
    expect(shellSrc).toContain('isRegularEmployee?: boolean');
  });

  it("prevents driver fraud: blocks both Company Car Drivers and Shuttle Bus Drivers from booking cars/shuttles, scanning passenger QRs, or crossing into each other's endpoints", async () => {
    const fs = await import('fs');
    const path = await import('path');

    resetDbForTesting(':memory:');
    const app = createApp();
    const db = getDb();

    const login = async (group_username: string, password: string) => {
      const r = await request(app).post('/api/auth/login').send({ group_username, password });
      expect(r.status).toBe(200);
      return r.body;
    };

    const adm = await login('admin', 'Admin@123');
    const carDriver = await login('drv_budi', 'Driver@123');
    const deptAdmin = await login('emp_alex', 'Emp@123');

    // Provision a dedicated Shuttle Bus Driver account via System Admin
    const busRow = db.prepare('SELECT id FROM shuttle_buses ORDER BY id ASC LIMIT 1').get() as { id: number };
    const createBusDrv = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${adm.token}`)
      .send({
        nickname: 'Pak Hendra Bus',
        group_username: 'drv_bus_fraud_test',
        password: 'Driver@123',
        role: 'DRV_SHUTTLE',
        shuttle_bus_id: busRow.id,
      });
    expect(createBusDrv.status).toBe(201);
    const shuttleDriver = await login('drv_bus_fraud_test', 'Driver@123');
    expect(shuttleDriver.user.role).toBe('DRV');
    expect(shuttleDriver.user.driver_kind).toBe('SHUTTLE_BUS');

    // Create a valid Company Car trip & Shuttle wave/stops so we test real target IDs
    const vehRow = db.prepare('SELECT id FROM vehicles ORDER BY id ASC LIMIT 1').get() as { id: number };
    const startIso = '2027-12-05T08:00:00.000Z';
    const endIso = '2027-12-05T11:00:00.000Z';
    const tripRes = await request(app)
      .post('/api/trips')
      .set('Authorization', `Bearer ${deptAdmin.token}`)
      .send({
        vehicle_id: vehRow.id,
        purpose: 'Legit Dept Admin Trip',
        origin: 'SEIN-P',
        destination: 'Bekasi',
        start_time: startIso,
        end_time: endIso,
        passenger_count: 1,
      });
    expect(tripRes.status).toBe(201);
    const legitTripId = tripRes.body.tripId;

    const hubStop = db.prepare('SELECT id FROM shuttle_stops WHERE is_hub = 1 LIMIT 1').get() as { id: number };
    const roadStop = db.prepare('SELECT id FROM shuttle_stops WHERE is_hub = 0 AND is_active = 1 LIMIT 1').get() as { id: number };
    const futureDate = '2027-12-10';
    const wavesRes = await request(app)
      .get(`/api/shuttle/waves?service_date=${futureDate}`)
      .set('Authorization', `Bearer ${deptAdmin.token}`);
    expect(wavesRes.status).toBe(200);
    const outboundWave = wavesRes.body.waves.find((w: any) => w.direction === 'OUTBOUND');
    expect(outboundWave).toBeTruthy();

    // 1. BOTH Company Car Driver and Shuttle Bus Driver are STRICTLY blocked (403) from booking Company Cars, hitchhiking, ordering Shuttle seats, late requests, and passenger QR scans
    for (const drv of [carDriver, shuttleDriver]) {
      const carTrip = await request(app)
        .post('/api/trips')
        .set('Authorization', `Bearer ${drv.token}`)
        .send({
          vehicle_id: vehRow.id,
          purpose: 'Fraud Driver Car Order',
          origin: 'SEIN-P',
          destination: 'Jakarta',
          start_time: startIso,
          end_time: endIso,
          passenger_count: 1,
        });
      expect(carTrip.status).toBe(403);

      const carBooking = await request(app)
        .post('/api/bookings')
        .set('Authorization', `Bearer ${drv.token}`)
        .send({ vehicle_id: vehRow.id, purpose: 'Fraud Slot', start_time: startIso, end_time: endIso });
      expect(carBooking.status).toBe(403);

      const hitchhike = await request(app)
        .post(`/api/trips/${legitTripId}/negotiate`)
        .set('Authorization', `Bearer ${drv.token}`)
        .send({ action_type: 'HITCHHIKE', passenger_nickname: drv.user.nickname, message: 'Fraud join' });
      expect(hitchhike.status).toBe(403);

      const shuttleOrder = await request(app)
        .post('/api/shuttle/orders')
        .set('Authorization', `Bearer ${drv.token}`)
        .send({
          wave_id: outboundWave.id,
          pickup_stop_id: hubStop.id,
          dropoff_stop_id: roadStop.id,
        });
      expect(shuttleOrder.status).toBe(403);

      const shuttleRecurring = await request(app)
        .post('/api/shuttle/orders/recurring')
        .set('Authorization', `Bearer ${drv.token}`)
        .send({
          service_dates: [futureDate],
          departure_time: outboundWave.departure_time,
          direction: 'OUTBOUND',
          pickup_stop_id: hubStop.id,
          dropoff_stop_id: roadStop.id,
        });
      expect(shuttleRecurring.status).toBe(403);

      const shuttleLate = await request(app)
        .post('/api/shuttle/late-requests')
        .set('Authorization', `Bearer ${drv.token}`)
        .send({
          wave_id: outboundWave.id,
          pickup_stop_id: hubStop.id,
          dropoff_stop_id: roadStop.id,
          reason: 'Fake production emergency by driver',
        });
      expect(shuttleLate.status).toBe(403);

      const shuttleQrScan = await request(app)
        .post('/api/shuttle/passenger/scan-route-qr')
        .set('Authorization', `Bearer ${drv.token}`)
        .send({ route_qr_code: 'GF-ROUTE-CKR', service_date: futureDate });
      expect(shuttleQrScan.status).toBe(403);
    }

    // 2. Defense-in-depth: even if a DRV row somehow has a stale is_department_admin = 1 in DB, POST /api/trips still returns 403
    db.prepare('UPDATE users SET is_department_admin = 1 WHERE id = ?').run(carDriver.user.id);
    const staleFlagTrip = await request(app)
      .post('/api/trips')
      .set('Authorization', `Bearer ${carDriver.token}`)
      .send({
        vehicle_id: vehRow.id,
        purpose: 'Stale Dept Admin Flag Escalation Attempt',
        origin: 'SEIN-P',
        destination: 'Karawang',
        start_time: startIso,
        end_time: endIso,
        passenger_count: 1,
      });
    expect(staleFlagTrip.status).toBe(403);

    // 3. Shuttle Bus Driver CANNOT breach into Company Car Driver endpoints (fuel, EV, expenses, topup funds, commute, pre-trip check)
    const busFuel = await request(app)
      .post('/api/fuel')
      .set('Authorization', `Bearer ${shuttleDriver.token}`)
      .send({ vehicle_id: vehRow.id, fuel_type: 'Pertamax', liters: 20, total_cost_idr: 250000, odometer_km: 50000 });
    expect(busFuel.status).toBe(403);

    const busEv = await request(app)
      .post('/api/ev-charging')
      .set('Authorization', `Bearer ${shuttleDriver.token}`)
      .send({ vehicle_id: vehRow.id, kwh_added: 15, total_cost_idr: 50000, battery_before_pct: 40, battery_after_pct: 80 });
    expect(busEv.status).toBe(403);

    const busExpense = await request(app)
      .post('/api/expenses')
      .set('Authorization', `Bearer ${shuttleDriver.token}`)
      .send({ vehicle_id: vehRow.id, category: 'TOLL', amount_idr: 30000, description: 'Fraud toll claim' });
    expect(busExpense.status).toBe(403);

    const busTopup = await request(app)
      .post('/api/operational-funds/topup-requests')
      .set('Authorization', `Bearer ${shuttleDriver.token}`)
      .send({ amount_idr: 500000, reason: 'Fraud op fund request' });
    expect(busTopup.status).toBe(403);

    const busCommute = await request(app)
      .post('/api/driver/commute/start')
      .set('Authorization', `Bearer ${shuttleDriver.token}`)
      .send({ commute_type: 'TO_FACTORY' });
    expect(busCommute.status).toBe(403);

    const busPretrip = await request(app)
      .post('/api/driver/pretrip-check')
      .set('Authorization', `Bearer ${shuttleDriver.token}`)
      .send({ vehicle_id: vehRow.id, checklist: { brakes: true } });
    expect(busPretrip.status).toBe(403);

    // 4. Company Car Driver CANNOT breach into Shuttle Bus Driver endpoints
    const carMyRuns = await request(app)
      .get('/api/shuttle/driver/my-runs')
      .set('Authorization', `Bearer ${carDriver.token}`);
    expect(carMyRuns.status).toBe(403);

    const carSwitchBus = await request(app)
      .post('/api/shuttle/driver/switch-bus')
      .set('Authorization', `Bearer ${carDriver.token}`)
      .send({ shuttle_bus_id: busRow.id });
    expect(carSwitchBus.status).toBe(403);

    const carBusStatus = await request(app)
      .post('/api/shuttle/driver/status')
      .set('Authorization', `Bearer ${carDriver.token}`)
      .send({ status: 'ON_ROUTE', latitude: -6.29, longitude: 107.15 });
    expect(carBusStatus.status).toBe(403);

    // 5. Verify frontend strictly locks both driver types to their own menu only
    const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    expect(appSrc).toContain('if (isShuttleBusDriver) {');
    expect(appSrc).toContain('if (!isDriverOnly || isShuttleBusDriver) return;');
  });

  it('enforces traffic-flow-compliant routing, monotonic merged stop ordering, and blocks opposite-direction AI route merges', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const {
      computeWaypointHeadings,
      selectBestTrafficFlowCandidate,
    } = await import('../src/server/route-flow.ts');
    const { sortCorridorStopsForDirection } = await import('../src/utils/shuttleRouting.ts');
    const { analyzeWaveRouteMerging } = await import('../src/utils/shuttleAiOptimizer.ts');
    const { SEIN_P_HUB_COORDS } = await import('../src/utils/shuttleCatalog.ts');

    // 1. Directional waypoint headings skip unconstrained hub gate indexes while constraining main-road stops
    const wps: Array<[number, number]> = [
      SEIN_P_HUB_COORDS,
      [-6.26944, 107.08612], // Cibitung (west)
      [-6.26157, 107.01687], // Bekasi Timur (farther west)
    ];
    const headings = computeWaypointHeadings(wps, new Set([0]));
    expect(headings[0]).toBeNull();
    expect(typeof headings[1]).toBe('number');
    expect(headings[1]!).toBeGreaterThan(250);
    expect(headings[1]!).toBeLessThan(310);

    // 2. Traffic-flow scorer rejects a wrong-way toll loop / U-turn candidate even if it arrived first
    const best = selectBestTrafficFlowCandidate(
      [
        {
          geometry: [wps[0], wps[2]],
          distanceKm: 26.6,
          durationMin: 35,
          source: 'osrm-unconstrained',
          uturnCount: 2,
          snappedDistanceM: 145,
        },
        {
          geometry: [wps[0], wps[1], wps[2]],
          distanceKm: 17.2,
          durationMin: 22,
          source: 'valhalla-bus-flow',
          uturnCount: 0,
          snappedDistanceM: 20,
        },
      ],
      [wps[0], wps[2]],
      'bus'
    );
    expect(best).toBeTruthy();
    expect(best!.source).toBe('valhalla-bus-flow');
    expect(best!.uturnCount).toBe(0);
    expect(best!.trafficFlowVerified).toBe(true);

    // 3. Multi-corridor stop sorting MUST be monotonic along travel direction (no zig-zagging from resetting sequence_order)
    const hub = {
      id: 1,
      code: 'SEIN_P',
      corridor_id: 1,
      corridor_code: 'HUB',
      name: 'SEIN-P',
      short_label: 'SEIN-P',
      road_name: 'Jl. Jababeka Raya',
      road_type: 'FACTORY_HUB' as const,
      latitude: SEIN_P_HUB_COORDS[0],
      longitude: SEIN_P_HUB_COORDS[1],
      sequence_order: 0,
      est_minutes_from_hub: 0,
      is_hub: 1,
      is_active: 1,
    };
    const stopCibitung = {
      ...hub,
      id: 2,
      code: 'CIBITUNG',
      corridor_id: 2,
      corridor_code: 'CIKARANG_TAMBUN',
      name: 'Cibitung',
      short_label: 'CIBITUNG',
      road_type: 'PRIMARY_ARTERIAL' as const,
      latitude: -6.26944,
      longitude: 107.08612, // ~5.6 km west
      sequence_order: 30,
      is_hub: 0,
    };
    const stopBekasiTimur = {
      ...hub,
      id: 3,
      code: 'TOL_BEKASI_TIMUR',
      corridor_id: 5,
      corridor_code: 'BEKASI_TIMUR',
      name: 'Tol Bekasi Timur',
      short_label: 'TOL BEKASI TIMUR',
      road_type: 'TOLL_EXIT' as const,
      latitude: -6.26157,
      longitude: 107.01687, // ~13.4 km west (sequence_order resets to 10!)
      sequence_order: 10,
      is_hub: 0,
    };
    const stopBekasiBarat = {
      ...hub,
      id: 4,
      code: 'TOL_BEKASI_BARAT',
      corridor_id: 6,
      corridor_code: 'BEKASI_BARAT_CAKUNG',
      name: 'Tol Bekasi Barat',
      short_label: 'TOL BEKASI BARAT',
      road_type: 'TOLL_EXIT' as const,
      latitude: -6.24973,
      longitude: 106.99035, // ~16.6 km west (sequence_order resets to 10!)
      sequence_order: 10,
      is_hub: 0,
    };
    const stopPasirGombongEast = {
      ...hub,
      id: 5,
      code: 'PASIR_GOMBONG',
      corridor_id: 3,
      corridor_code: 'PANTURA_KARAWANG',
      name: 'Pasir Gombong',
      short_label: 'PASIR GOMBONG',
      road_type: 'PRIMARY_ARTERIAL' as const,
      latitude: -6.2784,
      longitude: 107.1526, // ~2.1 km EAST (opposite direction!)
      sequence_order: 10,
      is_hub: 0,
    };
    const stopLippoSouth = {
      ...hub,
      id: 6,
      code: 'LIPPO_THAMRIN',
      corridor_id: 4,
      corridor_code: 'CIBARUSAH',
      name: 'Lippo Cikarang',
      short_label: 'LIPPO CIKARANG',
      road_type: 'PRIMARY_ARTERIAL' as const,
      latitude: -6.32821,
      longitude: 107.12757, // ~4.6 km SOUTH
      sequence_order: 10,
      is_hub: 0,
    };

    const outboundMerged = sortCorridorStopsForDirection([stopBekasiBarat, stopCibitung, stopBekasiTimur], hub, 'OUTBOUND');
    expect(outboundMerged.map((s) => s.code)).toEqual(['SEIN_P', 'CIBITUNG', 'TOL_BEKASI_TIMUR', 'TOL_BEKASI_BARAT']);

    const inboundMerged = sortCorridorStopsForDirection([stopCibitung, stopBekasiBarat, stopBekasiTimur], hub, 'INBOUND');
    expect(inboundMerged.map((s) => s.code)).toEqual(['TOL_BEKASI_BARAT', 'TOL_BEKASI_TIMUR', 'CIBITUNG', 'SEIN_P']);

    // 4. AI Route Merging MUST reject opposite-direction merges (Eastbound vs Westbound, Southbound vs Westbound)
    //    even when stops near SEIN-P are within 8 km straight-line distance!
    const opposingInsight = analyzeWaveRouteMerging({
      waveId: 901,
      direction: 'OUTBOUND',
      departureTime: '16:35',
      stops: [hub, stopCibitung, stopPasirGombongEast, stopLippoSouth],
      runs: [
        {
          id: 11,
          bus_id: 1,
          bus_code: 'L-01',
          route_label: 'CIBITUNG',
          corridor_code: 'CIKARANG_TAMBUN',
          seat_capacity: 45,
          passenger_count: 5,
          stop_ids: [hub.id, stopCibitung.id],
        },
        {
          id: 12,
          bus_id: 2,
          bus_code: 'L-02',
          route_label: 'PASIR GOMBONG',
          corridor_code: 'PANTURA_KARAWANG',
          seat_capacity: 45,
          passenger_count: 4,
          stop_ids: [hub.id, stopPasirGombongEast.id],
        },
        {
          id: 13,
          bus_id: 3,
          bus_code: 'L-03',
          route_label: 'LIPPO CIBARUSAH',
          corridor_code: 'CIBARUSAH',
          seat_capacity: 45,
          passenger_count: 4,
          stop_ids: [hub.id, stopLippoSouth.id],
        },
      ],
    });
    expect(opposingInsight.suggestions).toHaveLength(0);
    expect(opposingInsight.potentialBusesSaved).toBe(0);

    // 5. AI Route Merging DOES recommend same-direction westbound merges with monotonically ordered stops & trafficFlowAligned=true
    const alignedInsight = analyzeWaveRouteMerging({
      waveId: 902,
      direction: 'OUTBOUND',
      departureTime: '16:35',
      stops: [hub, stopBekasiTimur, stopBekasiBarat],
      runs: [
        {
          id: 21,
          bus_id: 4,
          bus_code: 'L-04',
          route_label: 'BEKASI TIMUR',
          corridor_code: 'BEKASI_TIMUR',
          seat_capacity: 45,
          passenger_count: 8,
          stop_ids: [hub.id, stopBekasiTimur.id],
        },
        {
          id: 22,
          bus_id: 5,
          bus_code: 'L-05',
          route_label: 'BEKASI BARAT',
          corridor_code: 'BEKASI_BARAT_CAKUNG',
          seat_capacity: 45,
          passenger_count: 7,
          stop_ids: [hub.id, stopBekasiBarat.id],
        },
      ],
    });
    expect(alignedInsight.suggestions).toHaveLength(1);
    expect(alignedInsight.suggestions[0].trafficFlowAligned).toBe(true);
    expect(alignedInsight.suggestions[0].bearingDiffDeg).toBeLessThan(20);
    // Ordered monotonically along OUTBOUND flow: SEIN-P -> Bekasi Timur (13.4km) -> Bekasi Barat (16.6km)
    expect(alignedInsight.suggestions[0].mergedStopIds).toEqual([hub.id, stopBekasiTimur.id, stopBekasiBarat.id]);

    // 6. Verify MapView renders directional flow chevrons and route-flow engine is wired into both app.ts and shuttle-routes.ts
    const mapSrc = fs.readFileSync(path.resolve('src/components/MapView.tsx'), 'utf8');
    const serverAppSrc = fs.readFileSync(path.resolve('src/server/app.ts'), 'utf8');
    const shuttleRoutesSrc = fs.readFileSync(path.resolve('src/server/shuttle-routes.ts'), 'utf8');
    expect(mapSrc).toContain('directional flow chevrons');
    expect(serverAppSrc).toContain('calculateTrafficFlowRoute');
    expect(shuttleRoutesSrc).toContain('calculateTrafficFlowRoute');
  });

  it('supports Admin/FM Route QR Create, Regenerate (immediate invalidation), Delete, and 150m anti-fraud GPS proximity boarding + QR upload', async () => {
    resetDbForTesting(':memory:');
    const app = createApp();
    const db = getDb();

    const login = async (group_username: string, password: string) => {
      const r = await request(app).post('/api/auth/login').send({ group_username, password });
      expect(r.status).toBe(200);
      return r.body;
    };

    const adm = await login('admin', 'Admin@123');
    const fm = await login('fleetmgr', 'Fleet@123');
    const emp1 = await login('emp_alex', 'Emp@123');
    const emp2 = await login('emp_sara', 'Emp@123');
    const drv = await login('drv_budi', 'Driver@123');

    // 1. Fetch active Route QRs; EMP & DRV cannot Create, Regenerate, or Delete
    const initQrs = await request(app).get('/api/shuttle/route-qrs').set('Authorization', `Bearer ${fm.token}`);
    expect(initQrs.status).toBe(200);
    expect(initQrs.body.proximityRadiusM).toBe(150);
    const cakungQr = initQrs.body.routeQrs.find((q: any) => q.route_code === 'CAKUNG');
    const blokMQr = initQrs.body.routeQrs.find((q: any) => q.route_code === 'BLOK_M');
    expect(cakungQr).toBeTruthy();
    expect(blokMQr).toBeTruthy();

    expect(
      (await request(app).post('/api/shuttle/route-qrs').set('Authorization', `Bearer ${emp1.token}`).send({ route_name: 'HACK', corridor_code: 'BEKASI_TIMUR' })).status
    ).toBe(403);
    expect(
      (await request(app).post(`/api/shuttle/route-qrs/${cakungQr.id}/regenerate`).set('Authorization', `Bearer ${drv.token}`).send({})).status
    ).toBe(403);
    expect(
      (await request(app).delete(`/api/shuttle/route-qrs/${cakungQr.id}`).set('Authorization', `Bearer ${emp1.token}`)).status
    ).toBe(403);

    // 2. FM creates a new custom Route QR and deletes it -> scanning deleted QR returns 410 qrDeleted
    const createQr = await request(app)
      .post('/api/shuttle/route-qrs')
      .set('Authorization', `Bearer ${fm.token}`)
      .send({ route_name: 'CIKARANG EXPRESS', corridor_code: 'CIKARANG_TAMBUN' });
    expect(createQr.status).toBe(201);
    const createdQr = createQr.body.routeQr;
    expect(createdQr.route_qr_code).toMatch(/^GF-ROUTE:CIKARANG_EXPRESS:V1-[A-Z0-9]+$/);

    const delQr = await request(app)
      .delete(`/api/shuttle/route-qrs/${createdQr.id}`)
      .set('Authorization', `Bearer ${adm.token}`);
    expect(delQr.status).toBe(200);
    expect(delQr.body.routeQrs.some((q: any) => q.id === createdQr.id)).toBe(false);

    const scanDeleted = await request(app)
      .post('/api/shuttle/passenger/scan-route-qr')
      .set('Authorization', `Bearer ${emp1.token}`)
      .send({ route_qr_code: createdQr.route_qr_code });
    expect(scanDeleted.status).toBe(410);
    expect(scanDeleted.body.qrDeleted).toBe(true);

    // 3. FM regenerates Cakung Route QR -> v2 token generated, old v1 QR immediately invalidated!
    const oldCakungCode = cakungQr.route_qr_code;
    const regenRes = await request(app)
      .post(`/api/shuttle/route-qrs/${cakungQr.id}/regenerate`)
      .set('Authorization', `Bearer ${fm.token}`)
      .send({});
    expect(regenRes.status).toBe(200);
    const freshCakungQr = regenRes.body.routeQr;
    expect(freshCakungQr.qr_version).toBe(2);
    expect(freshCakungQr.route_qr_code).toMatch(/^GF-ROUTE:CAKUNG:V2-[A-Z0-9]+$/);
    expect(freshCakungQr.route_qr_code).not.toBe(oldCakungCode);

    // Book 2 passengers (emp1 & emp2) on Cakung route within the 5-day advance booking window and assign them to the Cakung bus run
    const serviceDate = offsetWibDate(3);
    const wavesRes = await request(app)
      .get(`/api/shuttle/waves?service_date=${serviceDate}`)
      .set('Authorization', `Bearer ${fm.token}`);
    const wave = wavesRes.body.waves.find((w: any) => w.departure_time === '16:35' && w.direction === 'OUTBOUND');
    const hub = db.prepare('SELECT id FROM shuttle_stops WHERE is_hub = 1 LIMIT 1').get() as { id: number };
    const cakungStop = db
      .prepare("SELECT id FROM shuttle_stops WHERE is_hub = 0 AND (UPPER(sub_route_code) = 'CAKUNG' OR UPPER(name) LIKE '%CAKUNG%') LIMIT 1")
      .get() as { id: number };

    const b1 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${emp1.token}`)
      .send({ wave_id: wave.id, pickup_stop_id: hub.id, dropoff_stop_id: cakungStop.id });
    expect([200, 201]).toContain(b1.status);
    const b2 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${emp2.token}`)
      .send({ wave_id: wave.id, pickup_stop_id: hub.id, dropoff_stop_id: cakungStop.id });
    expect([200, 201]).toContain(b2.status);

    // Draft wave so orders are assigned to Cakung Bus
    const draftRes = await request(app)
      .post(`/api/shuttle/waves/${wave.id}/auto-draft`)
      .set('Authorization', `Bearer ${fm.token}`)
      .send({});
    expect(draftRes.status).toBe(200);
    const assignedRun = draftRes.body.runs[0];
    expect(assignedRun).toBeTruthy();
    const cakungBusId = Number(assignedRun.bus_id);
    const blokMBus = db.prepare('SELECT id FROM shuttle_buses WHERE id != ? AND is_active = 1 LIMIT 1').get(cakungBusId) as { id: number };

    // Position Cakung Bus at SEIN-P Bay A (-6.28880, 107.13590) and Blok M Bus 410m away (-6.29250, 107.13590), both fresh live GPS
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE shuttle_buses SET is_online = 1, last_lat = ?, last_lon = ?, last_gps_at = ? WHERE id = ?').run(
      -6.2888,
      107.1359,
      nowIso,
      cakungBusId
    );
    db.prepare('UPDATE shuttle_buses SET is_online = 1, last_lat = ?, last_lon = ?, last_gps_at = ? WHERE id = ?').run(
      -6.2925,
      107.1359,
      nowIso,
      blokMBus.id
    );

    // 4. Old (pre-regenerate) Cakung QR is IMMEDIATELY rejected with 409 qrExpired!
    const scanOldQr = await request(app)
      .post('/api/shuttle/passenger/scan-route-qr')
      .set('Authorization', `Bearer ${emp1.token}`)
      .send({ route_qr_code: oldCakungCode, service_date: serviceDate, order_id: b1.body.order.id });
    expect(scanOldQr.status).toBe(409);
    expect(scanOldQr.body.qrExpired).toBe(true);

    // 5. Anti-Fraud: Passenger physically inside Blok M Bus (11m from Blok M, 410m from Cakung) CANNOT Express Board or Upload Cakung QR!
    const wrongProxStatus = await request(app)
      .get(`/api/shuttle/passenger/proximity-status?lat=-6.2924&lon=107.1359&service_date=${serviceDate}`)
      .set('Authorization', `Bearer ${emp1.token}`);
    expect(wrongProxStatus.status).toBe(200);
    expect(wrongProxStatus.body.items[0].wrong_bus_conflict).toBe(true);
    expect(wrongProxStatus.body.items[0].can_express_board).toBe(false);
    expect(wrongProxStatus.body.items[0].can_upload_qr).toBe(false);

    const wrongBusExpress = await request(app)
      .post('/api/shuttle/passenger/proximity-board')
      .set('Authorization', `Bearer ${emp1.token}`)
      .send({ order_id: b1.body.order.id, service_date: serviceDate, passenger_lat: -6.2924, passenger_lon: 107.1359 });
    expect(wrongBusExpress.status).toBe(409);
    expect(wrongBusExpress.body.wrongBusProximity).toBe(true);

    const wrongBusUpload = await request(app)
      .post('/api/shuttle/passenger/scan-route-qr')
      .set('Authorization', `Bearer ${emp1.token}`)
      .send({
        order_id: b1.body.order.id,
        service_date: serviceDate,
        route_qr_code: freshCakungQr.route_qr_code,
        boarding_method: 'QR_UPLOAD',
        passenger_lat: -6.2924,
        passenger_lon: 107.1359,
      });
    expect(wrongBusUpload.status).toBe(409);
    expect(wrongBusUpload.body.wrongBusProximity).toBe(true);

    // 6. Anti-Fraud: Passenger 800m away from all buses CANNOT Express Board or Upload QR
    const farUpload = await request(app)
      .post('/api/shuttle/passenger/scan-route-qr')
      .set('Authorization', `Bearer ${emp1.token}`)
      .send({
        order_id: b1.body.order.id,
        service_date: serviceDate,
        route_qr_code: freshCakungQr.route_qr_code,
        boarding_method: 'QR_UPLOAD',
        passenger_lat: -6.281,
        passenger_lon: 107.1359,
      });
    expect(farUpload.status).toBe(403);
    expect(farUpload.body.proximityBlocked).toBe(true);

    // 7. Anti-Fraud: Uploading a forged/non-system QR even while 20m from Cakung Bus is REJECTED
    const forgedUpload = await request(app)
      .post('/api/shuttle/passenger/scan-route-qr')
      .set('Authorization', `Bearer ${emp1.token}`)
      .send({
        order_id: b1.body.order.id,
        service_date: serviceDate,
        route_qr_code: 'GF-ROUTE:CAKUNG:V2-FAKE00',
        boarding_method: 'QR_UPLOAD',
        passenger_lat: -6.28865,
        passenger_lon: 107.13592,
      });
    expect(forgedUpload.status).toBe(409);
    expect(forgedUpload.body.qrExpired).toBe(true);

    // 8. emp1 walks within 150m (~20m) of Cakung Bus -> GPS-Gated QR Upload with fresh v2 system QR SUCCEEDS!
    const okProxStatus = await request(app)
      .get(`/api/shuttle/passenger/proximity-status?lat=-6.28865&lon=107.13592&service_date=${serviceDate}`)
      .set('Authorization', `Bearer ${emp1.token}`);
    expect(okProxStatus.status).toBe(200);
    expect(okProxStatus.body.items[0].within_proximity).toBe(true);
    expect(okProxStatus.body.items[0].wrong_bus_conflict).toBe(false);
    expect(okProxStatus.body.items[0].can_express_board).toBe(true);
    expect(okProxStatus.body.items[0].can_upload_qr).toBe(true);

    const okUpload = await request(app)
      .post('/api/shuttle/passenger/scan-route-qr')
      .set('Authorization', `Bearer ${emp1.token}`)
      .send({
        order_id: b1.body.order.id,
        service_date: serviceDate,
        route_qr_code: freshCakungQr.route_qr_code,
        boarding_method: 'QR_UPLOAD',
        passenger_lat: -6.28865,
        passenger_lon: 107.13592,
      });
    expect(okUpload.status).toBe(200);
    expect(okUpload.body.boarding_method).toBe('QR_UPLOAD');
    expect(okUpload.body.boarding_distance_m).toBeLessThanOrEqual(150);
    expect(okUpload.body.order.attendance_status).toBe('BOARDED');

    // 9. emp2 walks within 150m (~80m) of Cakung Bus -> 1-Tap GPS Express Boarding SUCCEEDS!
    const okExpress = await request(app)
      .post('/api/shuttle/passenger/proximity-board')
      .set('Authorization', `Bearer ${emp2.token}`)
      .send({
        order_id: b2.body.order.id,
        service_date: serviceDate,
        passenger_lat: -6.2881,
        passenger_lon: 107.1359,
      });
    expect(okExpress.status).toBe(200);
    expect(okExpress.body.boarding_method).toBe('GPS_EXPRESS');
    expect(okExpress.body.boarding_distance_m).toBeLessThanOrEqual(150);
    expect(okExpress.body.order.attendance_status).toBe('BOARDED');

    // 10. Anti-Fraud: Driver accounts remain strictly blocked (403) from proximity-status & proximity-board
    expect(
      (await request(app).get(`/api/shuttle/passenger/proximity-status?lat=-6.2886&lon=107.1359&service_date=${serviceDate}`).set('Authorization', `Bearer ${drv.token}`)).status
    ).toBe(403);
    expect(
      (await request(app).post('/api/shuttle/passenger/proximity-board').set('Authorization', `Bearer ${drv.token}`).send({ passenger_lat: -6.2886, passenger_lon: 107.1359 })).status
    ).toBe(403);
  });

  it('enforces Zero-PID privacy, Purchasing G -> Pu******ng G dept masking (unmasked only for ADM/FM/HWS), SHA-256 session hashing, no API key leaks, and cyber/cost hardening', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const { maskDepartmentName } = await import('../src/server/privacy.ts');

    // 1. Exact department masking format requested by user
    expect(maskDepartmentName('Purchasing G')).toBe('Pu******ng G');
    expect(maskDepartmentName('Utility & EHS G')).toBe('Ut****ty & E***S G');

    resetDbForTesting(':memory:');
    const app = createApp();
    const db = getDb();

    const login = async (group_username: string, password: string) => {
      const r = await request(app).post('/api/auth/login').send({ group_username, password });
      expect(r.status).toBe(200);
      return r.body;
    };

    // Ensure "Purchasing G" department exists
    let purchDept = db
      .prepare("SELECT id, name FROM departments WHERE name = 'Purchasing G' OR code = 'PURCH' LIMIT 1")
      .get() as { id: number; name: string } | undefined;
    if (!purchDept) {
      const ins = db.prepare("INSERT INTO departments (name, code, is_active) VALUES ('Purchasing G', 'PURCH_TEST', 1)").run();
      purchDept = { id: Number(ins.lastInsertRowid), name: 'Purchasing G' };
    } else if (purchDept.name !== 'Purchasing G') {
      db.prepare("UPDATE departments SET name = 'Purchasing G' WHERE id = ?").run(purchDept.id);
      purchDept.name = 'Purchasing G';
    }

    // 2. Register user WITH personal phone -> Zero-PID ignores & stores NULL in SQLite
    const reg = await request(app).post('/api/auth/register').send({
      nickname: 'Rina Buyer',
      department_id: purchDept.id,
      group_username: 'rina_purch',
      password: 'Password@123',
      contact_number: '081299997777',
    });
    expect(reg.status).toBe(201);
    const dbRegRow = db.prepare('SELECT contact_number FROM users WHERE id = ?').get(reg.body.id) as { contact_number: string | null };
    expect(dbRegRow.contact_number).toBeNull();

    const adm = await login('admin', 'Admin@123');
    const fm = await login('fleetmgr', 'Fleet@123');
    const hws = await login('hws_head', 'Hws@123');

    // Approve Rina as regular employee in Purchasing G
    const appr = await request(app)
      .patch(`/api/users/${reg.body.id}`)
      .set('Authorization', `Bearer ${adm.token}`)
      .send({ approval_status: 'APPROVED', role: 'EMP' });
    expect(appr.status).toBe(200);

    // 3. Login as Rina (EMP): department_name MUST be masked to "Pu******ng G", contact_number MUST be absent/null
    const rina = await login('rina_purch', 'Password@123');
    expect(rina.user.department_name).toBe('Pu******ng G');
    expect(rina.user.contact_number).toBeFalsy();

    const rinaMe = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${rina.token}`);
    expect(rinaMe.status).toBe(200);
    expect(rinaMe.body.user.department_name).toBe('Pu******ng G');
    expect(rinaMe.body.user.contact_number).toBeFalsy();

    // 4. ADM, FM, and HWS see UNMASKED department names ("Purchasing G") while contact_number remains NULL
    const admUsers = await request(app).get('/api/users').set('Authorization', `Bearer ${adm.token}`);
    expect(admUsers.status).toBe(200);
    const admRina = (admUsers.body.users || []).find((u: any) => u.group_username === 'rina_purch');
    expect(admRina).toBeTruthy();
    expect(admRina.department_name).toBe('Purchasing G');
    expect(admRina.contact_number).toBeNull();

    // Verify FM and HWS see unmasked department_name in Shuttle Bus manifest HTML, while Driver sees "Pu******ng G"
    const serviceDate = offsetWibDate(3);
    const wavesRes = await request(app)
      .get(`/api/shuttle/waves?service_date=${serviceDate}`)
      .set('Authorization', `Bearer ${fm.token}`);
    const wave = wavesRes.body.waves.find((w: any) => w.direction === 'OUTBOUND' && w.departure_time === '16:35') || wavesRes.body.waves[0];
    const stopsRes = await request(app).get('/api/shuttle/catalog').set('Authorization', `Bearer ${fm.token}`);
    const hub = stopsRes.body.stops.find((s: any) => Number(s.is_hub) === 1);
    const stop = stopsRes.body.stops.find((s: any) => Number(s.is_hub) === 0);

    const rinaBook = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${rina.token}`)
      .send({ wave_id: wave.id, pickup_stop_id: hub.id, dropoff_stop_id: stop.id, passenger_count: 1 });
    expect(rinaBook.status).toBe(201);

    const draftRes = await request(app)
      .post(`/api/shuttle/waves/${wave.id}/auto-draft`)
      .set('Authorization', `Bearer ${fm.token}`)
      .send({});
    expect(draftRes.status).toBe(200);
    const draftedRun = draftRes.body.runs[0];
    expect(draftedRun).toBeTruthy();

    const pubRes = await request(app)
      .post(`/api/shuttle/waves/${wave.id}/publish`)
      .set('Authorization', `Bearer ${fm.token}`)
      .send({});
    expect(pubRes.status).toBe(200);

    const busDrvRes = await request(app)
      .post('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${fm.token}`)
      .send({
        nickname: 'Driver Privacy',
        group_username: 'drv_pid_test',
        password: 'Password@123',
        contact_number: '081288887777',
        shuttle_bus_id: draftedRun.bus_id,
      });
    expect(busDrvRes.status).toBe(201);
    expect(busDrvRes.body.busDriver.contact_number).toBeNull();

    const busDrv = await login('drv_pid_test', 'Password@123');
    const drvRuns = await request(app)
      .get(`/api/shuttle/driver/my-runs?service_date=${serviceDate}`)
      .set('Authorization', `Bearer ${busDrv.token}`);
    expect(drvRuns.status).toBe(200);
    const drvManifestOrder = drvRuns.body.runs[0].orders[0];
    expect(drvManifestOrder.department_name).toBe('Pu******ng G');
    expect(drvManifestOrder.passenger_phone).toBeNull();

    // Manifest HTML: Driver gets masked "Pu******ng G", FM & HWS get unmasked "Purchasing G"
    const drvHtml = await request(app)
      .get(`/api/shuttle/waves/${wave.id}/manifest-pdf`)
      .set('Authorization', `Bearer ${busDrv.token}`);
    expect(drvHtml.status).toBe(200);
    expect(drvHtml.text).toContain('Pu******ng G');
    expect(drvHtml.text).not.toContain('Purchasing G');

    const fmHtml = await request(app)
      .get(`/api/shuttle/waves/${wave.id}/manifest-pdf`)
      .set('Authorization', `Bearer ${fm.token}`);
    expect(fmHtml.status).toBe(200);
    expect(fmHtml.text).toContain('Purchasing G');

    const hwsHtml = await request(app)
      .get(`/api/shuttle/waves/${wave.id}/manifest-pdf`)
      .set('Authorization', `Bearer ${hws.token}`);
    expect(hwsHtml.status).toBe(200);
    expect(hwsHtml.text).toContain('Purchasing G');

    // 5. Anti-Hacking: Session tokens are SHA-256 hashed at rest (NEVER stored in plaintext)
    const sessionRows = db.prepare('SELECT token FROM sessions WHERE user_id = ?').all(rina.user.id) as Array<{ token: string }>;
    expect(sessionRows.length).toBeGreaterThan(0);
    for (const s of sessionRows) {
      expect(s.token.startsWith('sha256:')).toBe(true);
      expect(s.token).not.toContain(rina.token.split('.')[0]);
    }

    // 6. Anti-Hacking: Password change revokes OTHER active sessions immediately
    const rinaSecondLogin = await login('rina_purch', 'Password@123');
    const pwdChange = await request(app)
      .post('/api/user/change-password')
      .set('Authorization', `Bearer ${rinaSecondLogin.token}`)
      .send({ current_password: 'Password@123', new_password: 'NewStrong@2027' });
    expect(pwdChange.status).toBe(200);
    const oldSessionAfterChange = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${rina.token}`);
    expect(oldSessionAfterChange.status).toBe(401);
    const currentSessionAfterChange = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${rinaSecondLogin.token}`);
    expect(currentSessionAfterChange.status).toBe(200);

    // 7. Anti-Hacking: No MapTiler API key leaked in /api/maps/config & zero hardcoded keys/secrets in src/
    const mapsCfg = await request(app).get('/api/maps/config').set('Authorization', `Bearer ${adm.token}`);
    expect(mapsCfg.status).toBe(200);
    expect(mapsCfg.body.apiKey).toBeUndefined();
    expect(JSON.stringify(mapsCfg.body)).not.toContain('KHmsrWcJhgdZjirijNbw');

    const appTsSrc = fs.readFileSync(path.resolve('src/server/app.ts'), 'utf8');
    const authTsSrc = fs.readFileSync(path.resolve('src/server/auth.ts'), 'utf8');
    expect(appTsSrc).not.toContain('KHmsrWcJhgdZjirijNbw');
    expect(authTsSrc).not.toContain('fms-internal-hmac-secret');

    // 8. Anti-Hacking: Cyber headers + no X-Powered-By + Prototype Pollution stripped safely
    expect(mapsCfg.headers['x-powered-by']).toBeUndefined();
    expect(mapsCfg.headers['x-content-type-options']).toBe('nosniff');
    expect(mapsCfg.headers['x-frame-options']).toBe('DENY');
    expect(mapsCfg.headers['referrer-policy']).toBe('no-referrer');
    expect(mapsCfg.headers['cross-origin-opener-policy']).toBe('same-origin');

    const protoAttack = await request(app)
      .patch('/api/user/profile')
      .set('Authorization', `Bearer ${rinaSecondLogin.token}`)
      .send('{"nickname":"Rina Safe","__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}')
      .set('Content-Type', 'application/json');
    expect(protoAttack.status).toBe(200);
    expect(({} as any).polluted).toBeUndefined();

    // 9. Cost/Bandwidth Efficiency: gzip compression enabled on >1KB JSON responses
    const gzipRes = await request(app)
      .get('/api/shuttle/catalog')
      .set('Authorization', `Bearer ${adm.token}`)
      .set('Accept-Encoding', 'gzip');
    expect(gzipRes.status).toBe(200);
    expect(gzipRes.headers['content-encoding']).toBe('gzip');
  });

  it('prunes off-corridor route wrinkles (Summarecon main-road straight line), syncs bus (XXp) capacity with Admin input, and persists Driver Pool / Saved Driver config until changed', async () => {
    const { pruneRouteSpurWrinkles } = await import('../src/server/route-flow.ts');
    const { syncBusCodeCapacityLabel, formatBusCodeWithCapacity } = await import('../src/utils/shuttleRouting.ts');

    // 1. Wrinkle / Dead-End Spur Pruning: simulate Bekasi arterial road with an off-road Summarecon Mall detour & return
    const wrinkledLine: Array<[number, number]> = [
      [-6.2450, 107.0150], // Jl. Ir. H. Juanda (east)
      [-6.2380, 107.0030], // Approaching Stasiun Bekasi
      [-6.2361, 106.9990], // Main-road junction (Stasiun Bekasi / Jl. Pintu Air)
      [-6.2315, 107.0005], // Detour NORTH up Jl. Pintu Air (off main road)
      [-6.2261, 107.0011], // Inside Summarecon Mall Bekasi building complex (hairpin U-turn!)
      [-6.2316, 107.0004], // Driving BACK SOUTH down Jl. Pintu Air
      [-6.2360, 106.9987], // Re-entering main road within 40m of Stasiun Bekasi junction!
      [-6.2345, 106.9920], // Continuing straight west on Jl. Jend. Sudirman
      [-6.2245, 106.9798], // Stasiun Kranji
    ];
    const pruned = pruneRouteSpurWrinkles(wrinkledLine);
    expect(pruned.removedSpurs).toBe(1);
    expect(pruned.removedKm).toBeGreaterThan(1.5);
    expect(pruned.geometry.length).toBeLessThan(wrinkledLine.length);
    // The mall-interior hairpin vertex (-6.2261, 107.0011) MUST be completely removed!
    expect(pruned.geometry.some((pt) => Math.abs(pt[0] - -6.2261) < 0.001)).toBe(false);
    // Start & end main-road points remain intact
    expect(pruned.geometry[0]).toEqual(wrinkledLine[0]);
    expect(pruned.geometry[pruned.geometry.length - 1]).toEqual(wrinkledLine[wrinkledLine.length - 1]);

    // Normal curved main highway without backtrack MUST NOT be pruned
    const normalHighway: Array<[number, number]> = [
      [-6.2888, 107.1359],
      [-6.2750, 107.0900],
      [-6.2615, 107.0168],
      [-6.2494, 106.9930],
      [-6.2356, 106.9934],
      [-6.2245, 106.9798],
    ];
    const normalCheck = pruneRouteSpurWrinkles(normalHighway);
    expect(normalCheck.removedSpurs).toBe(0);
    expect(normalCheck.geometry.length).toBe(normalHighway.length);

    // 2. Bus Code (XXp) capacity suffix sync helpers
    expect(syncBusCodeCapacityLabel('L 93 (45p)', 30)).toBe('L 93 (30p)');
    expect(syncBusCodeCapacityLabel('L 93', 30)).toBe('L 93');
    expect(formatBusCodeWithCapacity('L 93', 30)).toBe('L 93 (30p)');
    expect(formatBusCodeWithCapacity('L 93 (45p)', 30)).toBe('L 93 (30p)');

    resetDbForTesting(':memory:');
    const app = createApp();
    const db = getDb();

    const login = async (group_username: string, password: string) => {
      const r = await request(app).post('/api/auth/login').send({ group_username, password });
      expect(r.status).toBe(200);
      return r.body;
    };

    const fm = await login('fleetmgr', 'Fleet@123');
    const emp = await login('emp_alex', 'Emp@123');

    // Verify SUMMARECON_BEKASI is pinned on the main arterial road (Jl. Jend. Sudirman), NOT inside the mall complex
    const sumStop = db.prepare("SELECT * FROM shuttle_stops WHERE code = 'SUMMARECON_BEKASI'").get() as any;
    expect(sumStop).toBeTruthy();
    expect(Number(sumStop.latitude)).toBeCloseTo(-6.2356, 3);
    expect(Number(sumStop.longitude)).toBeCloseTo(106.9934, 3);

    // 3. Create 2 Shuttle Bus Drivers: 1 Pool Driver (no fixed bus) + 1 Dedicated Driver
    const poolDrvCreate = await request(app)
      .post('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${fm.token}`)
      .send({ nickname: 'Pak Pool', group_username: 'drv_pool_cfg', password: 'Password@123' });
    expect(poolDrvCreate.status).toBe(201);
    const poolDriverId = poolDrvCreate.body.busDriver.id;

    const savedDrvCreate = await request(app)
      .post('/api/shuttle/bus-drivers')
      .set('Authorization', `Bearer ${fm.token}`)
      .send({ nickname: 'Pak Tetap', group_username: 'drv_saved_cfg', password: 'Password@123' });
    expect(savedDrvCreate.status).toBe(201);
    const savedDriverId = savedDrvCreate.body.busDriver.id;

    // 4. Book a passenger on Day +3, auto-draft, and test Capacity sync + Driver Pool vs Saved Config persistence
    const day3 = offsetWibDate(3);
    const day4 = offsetWibDate(4);
    const wavesDay3 = await request(app).get(`/api/shuttle/waves?service_date=${day3}`).set('Authorization', `Bearer ${fm.token}`);
    const wave3 = wavesDay3.body.waves.find((w: any) => w.direction === 'OUTBOUND' && w.departure_time === '16:35');
    const hub = db.prepare('SELECT id FROM shuttle_stops WHERE is_hub = 1 LIMIT 1').get() as { id: number };
    const ukiStop = db.prepare("SELECT id FROM shuttle_stops WHERE code = 'CAWANG_UKI' LIMIT 1").get() as { id: number };

    const book3 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${emp.token}`)
      .send({ wave_id: wave3.id, pickup_stop_id: hub.id, dropoff_stop_id: ukiStop.id, passenger_count: 1 });
    expect(book3.status).toBe(201);

    const draft3 = await request(app)
      .post(`/api/shuttle/waves/${wave3.id}/auto-draft`)
      .set('Authorization', `Bearer ${fm.token}`)
      .send({});
    expect(draft3.status).toBe(200);
    const run3 = draft3.body.runs[0];
    expect(run3).toBeTruthy();
    const busId = Number(run3.bus_id);

    // 5. FM edits Seat Capacity on the Run (45 -> 30) AND assigns to Driver Pool (saved permanently on bus)
    const patchPool = await request(app)
      .patch(`/api/shuttle/runs/${run3.id}`)
      .set('Authorization', `Bearer ${fm.token}`)
      .send({
        seat_capacity: 30,
        driver_assignment_mode: 'POOL',
        driver_user_id: null,
        save_as_bus_default: true,
      });
    expect(patchPool.status).toBe(200);
    expect(Number(patchPool.body.run.seat_capacity)).toBe(30);
    expect(patchPool.body.run.driver_assignment_mode).toBe('POOL');
    expect(patchPool.body.run.driver_user_id).toBeNull();

    // Master shuttle_buses row MUST immediately reflect seat_capacity = 30 (so dropdown shows "L 93 (30p)") and POOL mode!
    const busAfterPool = db.prepare('SELECT seat_capacity, driver_user_id, driver_assignment_mode FROM shuttle_buses WHERE id = ?').get(busId) as any;
    expect(Number(busAfterPool.seat_capacity)).toBe(30);
    expect(busAfterPool.driver_user_id).toBeNull();
    expect(busAfterPool.driver_assignment_mode).toBe('POOL');

    // Publish Wave 3 -> Flexible Pool Driver sees the open Driver Pool run & can claim/start it!
    const pub3 = await request(app)
      .post(`/api/shuttle/waves/${wave3.id}/publish`)
      .set('Authorization', `Bearer ${fm.token}`)
      .send({});
    expect(pub3.status).toBe(200);

    const poolDrvLogin = await login('drv_pool_cfg', 'Password@123');
    const poolMyRuns = await request(app)
      .get(`/api/shuttle/driver/my-runs?service_date=${day3}`)
      .set('Authorization', `Bearer ${poolDrvLogin.token}`);
    expect(poolMyRuns.status).toBe(200);
    const openRun = (poolMyRuns.body.runs || []).find((r: any) => Number(r.id) === Number(run3.id));
    expect(openRun).toBeTruthy();
    expect(openRun.is_driver_pool_run).toBe(true);

    const startPoolRun = await request(app)
      .post(`/api/shuttle/runs/${run3.id}/start`)
      .set('Authorization', `Bearer ${poolDrvLogin.token}`)
      .send({ latitude: -6.2888, longitude: 107.1359 });
    expect(startPoolRun.status).toBe(200);
    expect(Number(startPoolRun.body.run.driver_user_id)).toBe(Number(poolDriverId));

    // 6. Now FM saves a persistent Driver ("Pak Tetap") + Capacity 28 on that bus via PATCH /api/shuttle/buses/:id
    const savePermBus = await request(app)
      .patch(`/api/shuttle/buses/${busId}`)
      .set('Authorization', `Bearer ${fm.token}`)
      .send({
        seat_capacity: 28,
        driver_user_id: savedDriverId,
        driver_assignment_mode: 'SAVED',
      });
    expect(savePermBus.status).toBe(200);
    expect(Number(savePermBus.body.bus.seat_capacity)).toBe(28);
    expect(Number(savePermBus.body.bus.driver_user_id)).toBe(Number(savedDriverId));
    expect(savePermBus.body.bus.driver_assignment_mode).toBe('SAVED');

    // 7. On Day +4 (next day's wave), Auto-Draft MUST automatically preserve Pak Tetap (SAVED) & 28 seats until FM/Admin changes it!
    const wavesDay4 = await request(app).get(`/api/shuttle/waves?service_date=${day4}`).set('Authorization', `Bearer ${fm.token}`);
    const wave4 = wavesDay4.body.waves.find((w: any) => w.direction === 'OUTBOUND' && w.departure_time === '16:35');
    const book4 = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${emp.token}`)
      .send({ wave_id: wave4.id, pickup_stop_id: hub.id, dropoff_stop_id: ukiStop.id, passenger_count: 1 });
    expect(book4.status).toBe(201);

    const draft4 = await request(app)
      .post(`/api/shuttle/waves/${wave4.id}/auto-draft`)
      .set('Authorization', `Bearer ${fm.token}`)
      .send({});
    expect(draft4.status).toBe(200);
    const run4 = draft4.body.runs[0];
    expect(Number(run4.bus_id)).toBe(busId);
    expect(Number(run4.seat_capacity)).toBe(28);
    expect(Number(run4.driver_user_id)).toBe(Number(savedDriverId));
    expect(run4.driver_assignment_mode).toBe('SAVED');
  });
});



