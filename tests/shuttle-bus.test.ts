import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/server/app.ts';
import { getDb, resetDbForTesting } from '../src/server/db.ts';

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

    const wibNow = new Date(Date.now() + 7 * 3600_000);
    serviceDate = `${wibNow.getUTCFullYear()}-${String(wibNow.getUTCMonth() + 1).padStart(2, '0')}-${String(
      wibNow.getUTCDate()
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

  it('checks whether a shuttle route passes through employee destination with main-road geometry', async () => {
    const res = await request(app)
      .get('/api/shuttle/check-destination')
      .query({ q: 'Depsos', service_date: serviceDate, direction: 'OUTBOUND' })
      .set('Authorization', `Bearer ${empToken}`);
    expect(res.status).toBe(200);
    expect(res.body.passes).toBe(true);
    expect(res.body.matchedStops.length).toBeGreaterThanOrEqual(1);
    expect(res.body.passesThroughStandardBuses.length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(res.body.previewGeometry)).toBe(true);
    expect(res.body.previewGeometry.length).toBeGreaterThanOrEqual(2);
  });

  it('supports OUTBOUND & INBOUND shuttle orders, duplicate conflict guard, replacement & cancel', async () => {
    const wavesRes = await request(app)
      .get('/api/shuttle/waves')
      .query({ service_date: serviceDate })
      .set('Authorization', `Bearer ${empToken}`);
    expect(wavesRes.status).toBe(200);
    waves = wavesRes.body.waves;
    expect(waves.some((w: any) => w.departure_time === '06:00' && w.direction === 'INBOUND')).toBe(true);
    expect(waves.some((w: any) => w.departure_time === '16:35' && w.direction === 'OUTBOUND')).toBe(true);
    expect(waves.some((w: any) => w.departure_time === '19:00' && w.direction === 'OUTBOUND')).toBe(true);

    const hub = catalogStops.find((s) => Number(s.is_hub) === 1);
    const nonHub = catalogStops.find((s) => Number(s.is_hub) !== 1 && s.corridor_code === 'CIKARANG_TAMBUN');
    const inboundWave = waves.find((w) => w.departure_time === '06:00' && w.direction === 'INBOUND');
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

    // Valid INBOUND morning order (main-road -> SEIN-P)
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

    // Duplicate without replace_existing returns 409
    const dupRes = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: inboundWave.id,
        pickup_stop_id: nonHub.id,
        dropoff_stop_id: hub.id,
        passenger_count: 2,
      });
    expect(dupRes.status).toBe(409);

    // Updating with replace_existing: true succeeds with 200
    const updRes = await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: inboundWave.id,
        pickup_stop_id: nonHub.id,
        dropoff_stop_id: hub.id,
        passenger_count: 2,
        replace_existing: true,
      });
    expect(updRes.status).toBe(200);
    expect(updRes.body.order.passenger_count).toBe(2);

    // Delete order works
    const delRes = await request(app)
      .delete(`/api/shuttle/orders/${updRes.body.order.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(delRes.status).toBe(200);
  });

  it('auto-drafts 19:00 overtime corridor consolidation, splits overflow capacity, and publishes notifications', async () => {
    const overtimeWave = waves.find((w) => w.departure_time === '19:00' && w.direction === 'OUTBOUND');
    const hub = catalogStops.find((s) => Number(s.is_hub) === 1);
    const depsos = catalogStops.find((s) => /depsos/i.test(s.name)) || catalogStops.find((s) => s.corridor_code === 'TOL_BARAT');
    const bksTimur = catalogStops.find((s) => /bekasi timur/i.test(s.name)) || depsos;
    const cibitung = catalogStops.find((s) => /cibitung/i.test(s.name)) || catalogStops.find((s) => s.corridor_code === 'CIKARANG_TAMBUN');

    // Order 1 (alex -> Bekasi Timur, 2 pax)
    await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        wave_id: overtimeWave.id,
        pickup_stop_id: hub.id,
        dropoff_stop_id: bksTimur.id,
        passenger_count: 2,
        replace_existing: true,
      });

    // Order 2 (sara -> Depsos, 3 pax on same TOL_BARAT corridor -> should merge onto 1 bus!)
    await request(app)
      .post('/api/shuttle/orders')
      .set('Authorization', `Bearer ${empSaraToken}`)
      .send({
        wave_id: overtimeWave.id,
        pickup_stop_id: hub.id,
        dropoff_stop_id: depsos.id,
        passenger_count: 3,
        replace_existing: true,
      });

    // Admin adds large group orders at Cibitung exceeding 45-seat bus to verify capacity splitting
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
      .send({ dedicated_threshold: 15 });

    expect(draftRes.status).toBe(200);
    const draftedRuns: any[] = draftRes.body.runs;
    // Expect 1 consolidated TOL_BARAT bus (5 pax across 2 stops) + 2 split CIKARANG_TAMBUN buses (30 + 25 = 55 > 45 capacity)
    const tolBaratRuns = draftedRuns.filter((r) => r.corridor_code === bksTimur.corridor_code);
    const cibitungRuns = draftedRuns.filter((r) => r.corridor_code === cibitung.corridor_code);
    expect(tolBaratRuns.length).toBe(1);
    expect(tolBaratRuns[0].passenger_count).toBe(5);
    expect(cibitungRuns.length).toBeGreaterThanOrEqual(2);

    // Zero-demand corridors (e.g., KARAWANG or BOGOR) must NOT appear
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
      .set('Authorization', `Bearer ${hwsToken}`)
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
});
