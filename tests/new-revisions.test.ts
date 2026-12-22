import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/server/app.ts';
import { getDb, resetDbForTesting } from '../src/server/db.ts';
import { liveEvents } from '../src/server/events.ts';

describe('New Revisions: Passenger List, Driver Receipt DB Storage & Cyber Security Defense', () => {
  let app: ReturnType<typeof createApp>;
  let adminToken: string;
  let driverToken: string;
  let empToken: string;

  beforeAll(async () => {
    resetDbForTesting(':memory:');
    app = createApp();

    // Login as admin
    const adminRes = await request(app)
      .post('/api/auth/login')
      .send({ group_username: 'admin', password: 'Admin@123' });
    expect(adminRes.status).toBe(200);
    adminToken = adminRes.body.token;

    // Login as driver (drv_budi)
    const drvRes = await request(app)
      .post('/api/auth/login')
      .send({ group_username: 'drv_budi', password: 'Driver@123' });
    expect(drvRes.status).toBe(200);
    driverToken = drvRes.body.token;

    // Login as employee
    const empRes = await request(app)
      .post('/api/auth/login')
      .send({ group_username: 'emp_alex', password: 'Emp@123' });
    expect(empRes.status).toBe(200);
    empToken = empRes.body.token;
  });

  describe('Security Headers & Cyber Attack Defense', () => {
    it('sets strict security headers (CSP, X-Frame-Options, HSTS, Nosniff)', async () => {
      const res = await request(app).get('/api/health');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['strict-transport-security']).toBeDefined();
      expect(res.headers['content-security-policy']).toContain("default-src 'self'");
      expect(res.headers['permissions-policy']).toContain('camera=(self)');
    });

    it('locks out brute force login attempts after repeated failures', async () => {
      const badCredentials = { group_username: 'attacker.probe', password: 'wrongpassword' };
      // 7 failed attempts
      for (let i = 0; i < 7; i++) {
        const res = await request(app).post('/api/auth/login').send(badCredentials);
        expect(res.status).toBe(401);
      }
      // 8th failed attempt triggers lockout
      const res8 = await request(app).post('/api/auth/login').send(badCredentials);
      expect(res8.status).toBe(401);

      // Subsequent attempt gets 429 Too Many Requests
      const resLockout = await request(app).post('/api/auth/login').send(badCredentials);
      expect(resLockout.status).toBe(429);
      expect(resLockout.body.error).toContain('Temporarily locked for security protection');
    });
  });

  describe('Structured Passenger List', () => {
    it('accepts structured passengers array and stores passengers_json and formatted nickname', async () => {
      const startTime = new Date(Date.now() + 86400000).toISOString();
      const endTime = new Date(Date.now() + 90000000).toISOString();
      const passengers = [
        { id: 1, nickname: 'Budi' },
        { id: 2, nickname: 'Sarah' },
        { id: 3, nickname: 'Alex' },
      ];

      const res = await request(app)
        .post('/api/trips')
        .set('Authorization', `Bearer ${empToken}`)
        .send({
          vehicle_id: 1,
          purpose: 'Regional Client Review',
          origin: 'HQ Tower',
          destination: 'Sunter Plant',
          start_time: startTime,
          end_time: endTime,
          passenger_count: 3,
          passengers,
        });

      expect(res.status).toBe(201);
      expect(res.body.tripId).toBeDefined();

      const db = getDb();
      const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(res.body.tripId) as any;
      expect(trip).toBeDefined();
      expect(trip.passenger_count).toBe(3);
      expect(trip.passenger_nickname).toBe('1. Budi, 2. Sarah, 3. Alex');
      expect(trip.passengers_json).toBe(JSON.stringify(passengers));
    });
  });

  describe('Driver Receipt Upload & Database Storage', () => {
    // Valid PNG 1x1 image base64
    const validPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    it('successfully uploads driver expense receipt and stores in documents and expenses tables', async () => {
      const res = await request(app)
        .post('/api/expenses')
        .set('Authorization', `Bearer ${driverToken}`)
        .send({
          vehicle_id: 1,
          category: 'Toll',
          amount: 45000,
          description: 'Cikarang Utama Toll Gate',
          receipt_base64: validPngBase64,
          receipt_filename: 'toll_receipt.png',
          receipt_mime_type: 'image/png',
        });

      expect(res.status).toBe(201);
      const expense = res.body.expense;
      expect(expense.id).toBeDefined();
      expect(expense.amount).toBe(45000);
      expect(expense.category).toBe('Toll');
      expect(expense.receipt_document_id).toBeGreaterThan(0);
      expect(expense.receipt_data_url).toContain('data:image/png;base64,');
      expect(expense.receipt_filename).toBe('toll_receipt.png');

      // Verify stored in documents table
      const db = getDb();
      const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(expense.receipt_document_id) as any;
      expect(doc).toBeDefined();
      expect(doc.entity_type).toBe('EXPENSE');
      expect(doc.entity_id).toBe(expense.id);
      expect(doc.doc_type).toBe('Receipt');
      expect(doc.mime_type).toBe('image/png');
      expect(doc.content_base64).toBe(validPngBase64);
    });

    it('blocks disguised Windows executable (MZ header) disguised as receipt', async () => {
      // Fake executable with MZ header
      const exeBuffer = Buffer.from('MZThisIsAnExecutableFileDisguisedAsImage', 'utf8');
      const exeBase64 = exeBuffer.toString('base64');

      const res = await request(app)
        .post('/api/expenses')
        .set('Authorization', `Bearer ${driverToken}`)
        .send({
          vehicle_id: 1,
          category: 'Parking',
          amount: 20000,
          description: 'Disguised EXE probe',
          receipt_base64: exeBase64,
          receipt_filename: 'malicious.png',
          receipt_mime_type: 'image/png',
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Executable file disguised as receipt refused');
    });

    it('blocks EICAR antivirus test signature upload', async () => {
      const eicarBuffer = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'utf8');
      const eicarBase64 = eicarBuffer.toString('base64');

      const res = await request(app)
        .post('/api/expenses')
        .set('Authorization', `Bearer ${driverToken}`)
        .send({
          vehicle_id: 1,
          category: 'Gas',
          amount: 150000,
          description: 'EICAR signature probe',
          receipt_base64: eicarBase64,
          receipt_filename: 'eicar.pdf',
          receipt_mime_type: 'application/pdf',
        });

      expect(res.status).toBe(422);
      expect(res.body.error).toContain('EICAR signature quarantined');
    });

    it('refuses invalid magic bytes mismatching declared MIME type', async () => {
      // Random bytes with PNG declared MIME
      const randomBase64 = Buffer.from('NOTAPNGORVALIDHEADER12345678', 'utf8').toString('base64');

      const res = await request(app)
        .post('/api/expenses')
        .set('Authorization', `Bearer ${driverToken}`)
        .send({
          vehicle_id: 1,
          category: 'Parking',
          amount: 15000,
          description: 'Invalid magic bytes',
          receipt_base64: randomBase64,
          receipt_filename: 'bad.png',
          receipt_mime_type: 'image/png',
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('signature does not match declared MIME type');
    });
  });

  describe('Batch 10 Revisions: Fleet Map, Executive PDF, Odometer Photos, Roles (HWS, FM), & Ops Deletion', () => {
    it('GET /api/admin/fleet-map-positions returns all operational vehicles with GPS/pool coordinates, driver info, and status', async () => {
      const res = await request(app)
        .get('/api/admin/fleet-map-positions')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.vehicles)).toBe(true);
      expect(res.body.vehicles.length).toBeGreaterThanOrEqual(8);

      const firstVehicle = res.body.vehicles[0];
      expect(firstVehicle.id).toBeDefined();
      expect(firstVehicle.plate_number).toBeDefined();
      expect(firstVehicle.model_name).toBeDefined();
      expect(firstVehicle.energy_type).toBeDefined();
      expect(firstVehicle.lat).toBeDefined();
      expect(firstVehicle.lng).toBeDefined();
      expect(firstVehicle.driver_name).toBeDefined();
    });

    it('GET /api/reports/executive-pdf delivers binary PDF report with application/pdf Content-Type', async () => {
      const res = await request(app)
        .get('/api/reports/executive-pdf')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect(res.headers['content-disposition']).toContain('fleet_executive_report_idr.pdf');
      // Buffer starts with %PDF
      const buffer = res.body instanceof Buffer ? res.body : Buffer.from(res.text || '');
      expect(buffer.toString('utf8', 0, 4)).toBe('%PDF');
    });

    it('requires mandatory start odometer photo when driver starts trip', async () => {
      // 1. Create a trip
      const startTime = new Date(Date.now() + 100000).toISOString();
      const endTime = new Date(Date.now() + 3600000).toISOString();
      const tripRes = await request(app)
        .post('/api/trips')
        .set('Authorization', `Bearer ${empToken}`)
        .send({
          vehicle_id: 1,
          purpose: 'Inspection Run',
          origin: 'HQ Tower',
          destination: 'Sunter Plant',
          start_time: startTime,
          end_time: endTime,
          passenger_count: 1,
          passengers: [{ id: 1, nickname: 'Budi' }],
        });
      expect(tripRes.status).toBe(201);
      const tripId = tripRes.body.tripId;

      // 2. Approve the trip
      await request(app)
        .post(`/api/trips/${tripId}/approve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ comment: 'Approved for test' });

      // 3. Driver attempts start without photo when enforce_photo is true
      const failStart = await request(app)
        .post(`/api/driver/trips/${tripId}/start`)
        .set('Authorization', `Bearer ${driverToken}`)
        .send({
          start_odometer: 34500,
          enforce_photo: true,
        });
      expect(failStart.status).toBe(400);
      expect(failStart.body.error).toContain('Mandatory photo');

      // 4. Driver starts with valid photo
      const validPhoto = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const successStart = await request(app)
        .post(`/api/driver/trips/${tripId}/start`)
        .set('Authorization', `Bearer ${driverToken}`)
        .send({
          start_odometer: 34500,
          start_odometer_photo_url: validPhoto,
          enforce_photo: true,
        });
      expect(successStart.status).toBe(200);

      // 5. Driver attempts completion without photo when enforce_photo is true
      const failComplete = await request(app)
        .post(`/api/driver/trips/${tripId}/complete`)
        .set('Authorization', `Bearer ${driverToken}`)
        .send({
          end_odometer: 34545,
          parking_return_note: 'Returned to Bay 1',
          enforce_photo: true,
        });
      expect(failComplete.status).toBe(400);
      expect(failComplete.body.error).toContain('Mandatory photo');

      // 6. Driver completes with valid photo
      const successComplete = await request(app)
        .post(`/api/driver/trips/${tripId}/complete`)
        .set('Authorization', `Bearer ${driverToken}`)
        .send({
          end_odometer: 34545,
          end_odometer_photo_url: validPhoto,
          parking_return_note: 'Returned to Bay 1',
          enforce_photo: true,
        });
      expect(successComplete.status).toBe(200);
      expect(successComplete.body.trip.distance_km).toBe(45);
      expect(successComplete.body.trip.start_odometer_photo_url).toBe(validPhoto);
      expect(successComplete.body.trip.end_odometer_photo_url).toBe(validPhoto);
    });

    it('supports creating Head of WS (HWS) and Fleet Manager (FM) accounts by Administrator', async () => {
      // Create HWS user
      const hwsRes = await request(app)
        .post('/api/admin/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          group_username: 'hws_director',
          password: 'Password@123',
          nickname: 'Director Park',
          role: 'HWS',
          group_name: 'Management',
        });
      expect(hwsRes.status).toBe(201);
      expect(hwsRes.body.user.role).toBe('HWS');

      // Create FM user
      const fmRes = await request(app)
        .post('/api/admin/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          group_username: 'fm_supervisor',
          password: 'Password@123',
          nickname: 'Supervisor Kim',
          role: 'FM',
          group_name: 'GA / Pool Ops',
        });
      expect(fmRes.status).toBe(201);
      expect(fmRes.body.user.role).toBe('FM');
    });

    it('supports deleting vehicles and drivers by Administrator', async () => {
      // 1. Create a temporary vehicle to delete
      const addVeh = await request(app)
        .post('/api/vehicles')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          plate_number: 'B 9999 DEL',
          car_type: 'Sedan',
          model_name: 'Temp Test Car',
          capacity: 4,
          energy_type: 'Gasoline',
          pool_location: 'Pool Bay 99',
        });
      expect(addVeh.status).toBe(201);
      const vehId = addVeh.body.vehicle.id;

      // Delete vehicle
      const delVeh = await request(app)
        .delete(`/api/vehicles/${vehId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delVeh.status).toBe(200);

      // Verify deletion in DB
      const db = getDb();
      const checkVeh = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehId);
      expect(checkVeh).toBeUndefined();

      // 2. Create a temporary driver to delete
      const addDrv = await request(app)
        .post('/api/drivers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Temp Driver',
          phone_number: '081299999999',
          license_number: 'SIM-999999',
          license_expiry: '2028-12-31',
        });
      expect(addDrv.status).toBe(201);
      const drvId = addDrv.body.driver.id;

      // Delete driver
      const delDrv = await request(app)
        .delete(`/api/drivers/${drvId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delDrv.status).toBe(200);

      const checkDrv = db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(drvId);
      expect(checkDrv).toBeUndefined();
    });

    it('generates a concise 1-page executive report with summary tables, IDR currency, and digital APPROVED BY SYSTEM seals', async () => {
      const res = await request(app)
        .get('/api/reports/executive-pdf?format=html')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.text).toContain('GALAXYFLEET EXECUTIVE MANAGEMENT REPORT');
      expect(res.text).toContain('Vehicle Fleet & Energy Audit Summary');
      expect(res.text).toContain('Comprehensive Energy & Expense Ledger (IDR)');
      expect(res.text).toContain('Indonesian Rupiah (IDR)');
      expect(res.text).toContain('Head Of WS Part');
      expect(res.text).toContain('Fleet Operation PIC');
      expect(res.text).toContain('Executive General Manager');
      expect(res.text).toContain('APPROVED BY SYSTEM');
      expect(res.text).not.toContain('Workplace Service');
      expect(res.text).not.toContain('Fleet Operation Dispatcher');
      expect(res.text).not.toContain('Fleet Operations Dispatcher');
    });

    it('handles admin system data reset: requires confirmation code and resets operations and odometers', async () => {
      // 1. Non-admin cannot reset
      const nonAdminRes = await request(app)
        .post('/api/admin/system/reset-data')
        .set('Authorization', `Bearer ${empToken}`)
        .send({ mode: 'OPERATIONS_ONLY', confirmation_code: 'RESET' });
      expect(nonAdminRes.status).toBe(403);

      // 2. Reject missing confirmation code
      const badCodeRes = await request(app)
        .post('/api/admin/system/reset-data')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ mode: 'OPERATIONS_ONLY', confirmation_code: 'WRONG' });
      expect(badCodeRes.status).toBe(400);

      // 3. Reset operations only with custom odometer
      const resetOpsRes = await request(app)
        .post('/api/admin/system/reset-data')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          mode: 'OPERATIONS_ONLY',
          confirmation_code: 'RESET',
          vehicle_odometers: { 1: 500, 2: 1200 },
        });
      expect(resetOpsRes.status).toBe(200);
      expect(resetOpsRes.body.success).toBe(true);

      const db = getDb();
      // Trips & bookings must be 0
      const tripCount = db.prepare('SELECT COUNT(*) as c FROM trip_requests').get() as { c: number };
      expect(tripCount.c).toBe(0);
      const bkgCount = db.prepare('SELECT COUNT(*) as c FROM bookings').get() as { c: number };
      expect(bkgCount.c).toBe(0);

      // Vehicles must still exist with updated odometers
      const v1 = db.prepare('SELECT current_odometer FROM vehicles WHERE id = 1').get() as { current_odometer: number };
      expect(v1.current_odometer).toBe(500);

      // 4. Factory reset wipes test vehicles and drivers back to clean slate
      const factoryRes = await request(app)
        .post('/api/admin/system/reset-data')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          mode: 'FACTORY_RESET',
          confirmation_code: 'RESET',
        });
      expect(factoryRes.status).toBe(200);
      expect(factoryRes.body.success).toBe(true);

      const finalVehCount = db.prepare('SELECT COUNT(*) as c FROM vehicles').get() as { c: number };
      expect(finalVehCount.c).toBe(0);
      const finalDrvCount = db.prepare('SELECT COUNT(*) as c FROM driver_profiles').get() as { c: number };
      expect(finalDrvCount.c).toBe(0);
      const finalDeptCount = db.prepare('SELECT COUNT(*) as c FROM departments').get() as { c: number };
      expect(finalDeptCount.c).toBe(13);
    });

    it('provides Samsung-style simple yet elegant fleet car app icon with blue and white accents (no green)', async () => {
      const fs = await import('fs');
      const path = await import('path');

      // Check favicon.svg
      const favPath = path.resolve(__dirname, '../public/favicon.svg');
      const favContent = fs.readFileSync(favPath, 'utf8');
      expect(favContent).toContain('fleetCar');
      expect(favContent).toContain('#0072de'); // Samsung signature blue
      expect(favContent).toContain('#ffffff'); // White accent
      expect(favContent.toLowerCase()).not.toContain('#10b981');
      expect(favContent.toLowerCase()).not.toContain('#22c55e');

      // Check icon.svg
      const iconPath = path.resolve(__dirname, '../public/icons/icon.svg');
      const iconContent = fs.readFileSync(iconPath, 'utf8');
      expect(iconContent).toContain('fleetCar');
      expect(iconContent).toContain('#0072de');
      expect(iconContent).toContain('#ffffff');
      expect(iconContent.toLowerCase()).not.toContain('#10b981');
      expect(iconContent.toLowerCase()).not.toContain('#22c55e');

      // Check React Logo Component
      const logoPath = path.resolve(__dirname, '../src/components/SamsungBusLogo.tsx');
      const logoContent = fs.readFileSync(logoPath, 'utf8');
      expect(logoContent).toContain('SamsungFleetLogo');
      expect(logoContent).toContain('SamsungBusLogo');
      expect(logoContent).toContain('fleetCar');
    });

    it('provides public L4/L7 healthcheck and deep readiness probes for load balancers', async () => {
      // 1. Basic Liveness Probe
      const liveness = await request(app).get('/api/health');
      expect(liveness.status).toBe(200);
      expect(liveness.body.status).toBe('ok');
      expect(liveness.body.service).toContain('GalaxyFleet');
      expect(typeof liveness.body.uptime_sec).toBe('number');

      // 2. Healthz alias
      const healthz = await request(app).get('/api/healthz');
      expect(healthz.status).toBe(200);
      expect(healthz.body.status).toBe('ok');

      // 3. Deep Readiness Probe
      const deep = await request(app).get('/api/health/deep');
      expect(deep.status).toBe(200);
      expect(deep.body.status).toBe('ready');
      expect(deep.body.database).toBe('connected');
      expect(deep.body.sqlite_wal).toBe(true);
      expect(deep.body.memory).toBeUndefined();
    });

    it('enforces rate limiting headers and protects against traffic surges', async () => {
      const { createRateLimiter } = await import('../src/server/rate-limit.ts');
      const testLimiter = createRateLimiter({
        windowMs: 1000,
        maxRequests: 3,
        skipInTests: false,
      });

      const express = (await import('express')).default;
      const testApp = express();
      testApp.use(testLimiter);
      testApp.get('/test-ping', (_req, res) => res.json({ ok: true }));

      const res1 = await request(testApp).get('/test-ping');
      expect(res1.status).toBe(200);
      expect(res1.headers['x-ratelimit-remaining']).toBe('2');

      const res2 = await request(testApp).get('/test-ping');
      expect(res2.status).toBe(200);
      expect(res2.headers['x-ratelimit-remaining']).toBe('1');

      const res3 = await request(testApp).get('/test-ping');
      expect(res3.status).toBe(200);
      expect(res3.headers['x-ratelimit-remaining']).toBe('0');

      const res4 = await request(testApp).get('/test-ping');
      expect(res4.status).toBe(429);
      expect(res4.body.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(res4.headers['retry-after']).toBeDefined();
    });
  });

  describe('Driver Photo Management & Operations-Only Data Reset Safeguards', () => {
    let freshAdminToken: string;
    let freshDriverToken: string;
    let freshEmpToken: string;

    beforeAll(async () => {
      resetDbForTesting(':memory:');
      const adminRes = await request(app)
        .post('/api/auth/login')
        .send({ group_username: 'admin', password: 'Admin@123' });
      freshAdminToken = adminRes.body.token;

      const drvRes = await request(app)
        .post('/api/auth/login')
        .send({ group_username: 'drv_budi', password: 'Driver@123' });
      freshDriverToken = drvRes.body.token;

      const empRes = await request(app)
        .post('/api/auth/login')
        .send({ group_username: 'emp_alex', password: 'Emp@123' });
      freshEmpToken = empRes.body.token;
    });

    it('allows driver to update their profile photo via POST /api/driver/profile/photo', async () => {
      const samplePhotoBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const res = await request(app)
        .post('/api/driver/profile/photo')
        .set('Authorization', `Bearer ${freshDriverToken}`)
        .send({ photo_url: samplePhotoBase64 });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.driver).toBeDefined();
      expect(res.body.driver.photo_url).toBe(samplePhotoBase64);

      // Verify reflected in /api/drivers list
      const listRes = await request(app)
        .get('/api/drivers')
        .set('Authorization', `Bearer ${freshAdminToken}`);
      expect(listRes.status).toBe(200);
      const budi = listRes.body.drivers.find((d: any) => d.id === res.body.driver.id);
      expect(budi).toBeDefined();
      expect(budi.photo_url).toBe(samplePhotoBase64);
    });

    it('allows admin to update driver photo and details via PATCH /api/drivers/:id (Zero-PID scrubs phone)', async () => {
      const updatedPhoto = 'data:image/png;base64,UPDATED_ADMIN_AVATAR_SAMPLE';
      const res = await request(app)
        .patch('/api/drivers/1')
        .set('Authorization', `Bearer ${freshAdminToken}`)
        .send({
          photo_url: updatedPhoto,
          contact_number: '+62 811-9988-7766',
        });

      expect(res.status).toBe(200);
      expect(res.body.driver.photo_url).toBe(updatedPhoto);
      expect(res.body.driver.contact_number).toBeNull();
    });

    it('preserves vehicle plates, driver names, and driver phones when resetting operations data', async () => {
      const db = getDb();

      // Check state before reset
      const vehiclesBefore = db.prepare('SELECT registration_plate, make, model FROM vehicles').all() as any[];
      const driversBefore = db.prepare('SELECT full_name, licence_number, contact_number FROM driver_profiles').all() as any[];
      expect(vehiclesBefore.length).toBeGreaterThan(0);
      expect(driversBefore.length).toBeGreaterThan(0);

      // Create a test trip and booking
      const startTime = new Date(Date.now() + 100000).toISOString();
      const endTime = new Date(Date.now() + 200000).toISOString();
      const tripRes = await request(app)
        .post('/api/trips')
        .set('Authorization', `Bearer ${freshEmpToken}`)
        .send({
          vehicle_id: 1,
          purpose: 'Pre-Reset Test Trip',
          origin: 'HQ',
          destination: 'Airport',
          start_time: startTime,
          end_time: endTime,
        });
      expect(tripRes.status).toBe(201);

      // Perform Operations-Only Reset
      const resetRes = await request(app)
        .post('/api/admin/system/reset-data')
        .set('Authorization', `Bearer ${freshAdminToken}`)
        .send({
          mode: 'OPERATIONS_ONLY',
          confirmation_code: 'RESET',
        });

      expect(resetRes.status).toBe(200);
      expect(resetRes.body.success).toBe(true);
      expect(resetRes.body.mode).toBe('OPERATIONS_ONLY');

      // 1. Verify all vehicle registration plates and models are INTACT
      const vehiclesAfter = db.prepare('SELECT registration_plate, make, model FROM vehicles').all() as any[];
      expect(vehiclesAfter.length).toBe(vehiclesBefore.length);
      expect(vehiclesAfter.map((v) => v.registration_plate).sort()).toEqual(
        vehiclesBefore.map((v) => v.registration_plate).sort()
      );

      // 2. Verify all driver names, licence numbers, and phone numbers are INTACT
      const driversAfter = db.prepare('SELECT full_name, licence_number, contact_number FROM driver_profiles').all() as any[];
      expect(driversAfter.length).toBe(driversBefore.length);
      for (const drv of driversBefore) {
        const found = driversAfter.find((d) => d.full_name === drv.full_name);
        expect(found).toBeDefined();
        expect(found.licence_number).toBe(drv.licence_number);
        expect(found.contact_number).toBe(drv.contact_number);
      }

      // 3. Verify test trips, bookings, assignments, and audit trails of trips are PURGED
      const tripsAfter = db.prepare('SELECT COUNT(*) as c FROM trip_requests').get() as { c: number };
      const bookingsAfter = db.prepare('SELECT COUNT(*) as c FROM bookings').get() as { c: number };
      const assignmentsAfter = db.prepare('SELECT COUNT(*) as c FROM assignments').get() as { c: number };
      expect(tripsAfter.c).toBe(0);
      expect(bookingsAfter.c).toBe(0);
      expect(assignmentsAfter.c).toBe(0);
    });
  });

  describe('Dual-Approval Workflow (Fleet Operation PIC & Head Of WS Part with Admin Delegation)', () => {
    let picToken: string;
    let hwsToken: string;
    let currentAdminToken: string;
    let currentEmpToken: string;
    let currentDriverToken: string;

    beforeAll(async () => {
      // Login as Admin
      const adminRes = await request(app)
        .post('/api/auth/login')
        .send({ group_username: 'admin', password: 'Admin@123' });
      expect(adminRes.status).toBe(200);
      currentAdminToken = adminRes.body.token;

      // Login as Employee
      const empRes = await request(app)
        .post('/api/auth/login')
        .send({ group_username: 'emp_alex', password: 'Emp@123' });
      expect(empRes.status).toBe(200);
      currentEmpToken = empRes.body.token;

      // Login as Fleet Operation PIC (FM)
      const picRes = await request(app)
        .post('/api/auth/login')
        .send({ group_username: 'fleetmgr', password: 'Fleet@123' });
      expect(picRes.status).toBe(200);
      picToken = picRes.body.token;

      // Login as Head Of WS Part (HWS)
      const hwsRes = await request(app)
        .post('/api/auth/login')
        .send({ group_username: 'hws_head', password: 'Hws@123' });
      expect(hwsRes.status).toBe(200);
      hwsToken = hwsRes.body.token;

      // Login as Driver
      const drvRes = await request(app)
        .post('/api/auth/login')
        .send({ group_username: 'drv_budi', password: 'Driver@123' });
      expect(drvRes.status).toBe(200);
      currentDriverToken = drvRes.body.token;
    });

    it('requires both PIC and HWS approval when HWS account exists, or can be delegated by Admin', async () => {
      // 1. Employee submits a trip request
      const start = new Date(Date.now() + 3600000).toISOString();
      const end = new Date(Date.now() + 7200000).toISOString();
      const createRes = await request(app)
        .post('/api/trips')
        .set('Authorization', `Bearer ${currentEmpToken}`)
        .send({
          vehicle_id: 1,
          purpose: 'Official Site Inspection Trip',
          origin: 'HQ Building A',
          destination: 'Plant Site B',
          start_time: start,
          end_time: end,
        });
      expect(createRes.status).toBe(201);
      const tripId = createRes.body.tripId;

      // Verify trip list exposes dual approval metadata
      const listRes = await request(app)
        .get('/api/trips')
        .set('Authorization', `Bearer ${picToken}`);
      expect(listRes.status).toBe(200);
      const tripRecord = listRes.body.trips.find((t: any) => t.id === tripId);
      expect(tripRecord).toBeDefined();
      expect(tripRecord.requires_dual_approval).toBe(true);
      expect(tripRecord.pic_approved).toBe(false);
      expect(tripRecord.hws_approved).toBe(false);

      // 2. Stage 1: Fleet Operation PIC approves
      const picDecisionRes = await request(app)
        .post(`/api/trips/${tripId}/decision`)
        .set('Authorization', `Bearer ${picToken}`)
        .send({
          decision: 'APPROVED',
          reason: 'Vehicle and driver verified by PIC',
          driver_profile_id: 1,
        });
      expect(picDecisionRes.status).toBe(200);
      expect(picDecisionRes.body.status).toBe('PENDING_APPROVAL');
      expect(picDecisionRes.body.stage).toBe('AWAITING_HWS');
      expect(picDecisionRes.body.isFinal).toBe(false);

      // Verify duplicate approval by PIC is rejected
      const dupPicRes = await request(app)
        .post(`/api/trips/${tripId}/decision`)
        .set('Authorization', `Bearer ${picToken}`)
        .send({ decision: 'APPROVED' });
      expect(dupPicRes.status).toBe(400);

      // 3. Stage 2: Head Of WS Part approves
      const hwsDecisionRes = await request(app)
        .post(`/api/trips/${tripId}/decision`)
        .set('Authorization', `Bearer ${hwsToken}`)
        .send({
          decision: 'APPROVED',
          reason: 'Budget and WS operational schedule verified by Head Of WS Part',
        });
      expect(hwsDecisionRes.status).toBe(200);
      expect(hwsDecisionRes.body.status).toBe('APPROVED');
      expect(hwsDecisionRes.body.isFinal).toBe(true);

      // Verify trip is now APPROVED and booking confirmed
      const db = getDb();
      const updatedTrip = db.prepare('SELECT status FROM trip_requests WHERE id = ?').get(tripId) as { status: string };
      expect(updatedTrip.status).toBe('APPROVED');

      const booking = db.prepare('SELECT status FROM bookings WHERE trip_request_id = ?').get(tripId) as { status: string };
      expect(booking.status).toBe('ACTIVE');
    });

    it('allows Admin to delegate and immediately dispatch trip without waiting for both parties', async () => {
      // 1. Employee submits a trip request
      const start = new Date(Date.now() + 86400000).toISOString();
      const end = new Date(Date.now() + 90000000).toISOString();
      const createRes = await request(app)
        .post('/api/trips')
        .set('Authorization', `Bearer ${currentEmpToken}`)
        .send({
          vehicle_id: 2,
          purpose: 'Urgent Executive Dispatch',
          origin: 'HQ Building A',
          destination: 'Ministry Office',
          start_time: start,
          end_time: end,
        });
      expect(createRes.status).toBe(201);
      const tripId = createRes.body.tripId;

      // 2. Admin directly approves with delegation
      const adminDecisionRes = await request(app)
        .post(`/api/trips/${tripId}/decision`)
        .set('Authorization', `Bearer ${currentAdminToken}`)
        .send({
          decision: 'APPROVED',
          reason: 'Executive delegation: authorized directly by System Admin',
          driver_profile_id: 2,
        });
      expect(adminDecisionRes.status).toBe(200);
      expect(adminDecisionRes.body.status).toBe('APPROVED');
      expect(adminDecisionRes.body.isFinal).toBe(true);
      expect(adminDecisionRes.body.isDelegated).toBe(true);

      const db = getDb();
      const updatedTrip = db.prepare('SELECT status FROM trip_requests WHERE id = ?').get(tripId) as { status: string };
      expect(updatedTrip.status).toBe('APPROVED');
    });

    it('supports push notification subscriptions and delivers notifications to role mailboxes', async () => {
      // Subscribe PIC to web push notifications
      const subRes = await request(app)
        .post('/api/notifications/subscribe')
        .set('Authorization', `Bearer ${picToken}`)
        .send({
          endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/test-sub-pic',
          keys: { p256dh: 'test-p256dh-key', auth: 'test-auth-secret' },
        });
      expect(subRes.status).toBe(201);
      expect(subRes.body.subscribed).toBe(true);

      // Verify notifications endpoint works
      const notifsRes = await request(app)
        .get('/api/notifications')
        .set('Authorization', `Bearer ${picToken}`);
      expect(notifsRes.status).toBe(200);
      expect(Array.isArray(notifsRes.body.notifications)).toBe(true);
    });

    it('allows any account to fetch and update their profile details (nickname, phone, photo)', async () => {
      // Fetch current profile of currentEmpToken
      const profileRes = await request(app)
        .get('/api/user/profile')
        .set('Authorization', `Bearer ${currentEmpToken}`);
      expect(profileRes.status).toBe(200);
      expect(profileRes.body.user).toBeDefined();
      expect(profileRes.body.user.role).toBe('EMP');

      // Update profile (Zero-PID: contact_number is ignored & scrubbed)
      const patchRes = await request(app)
        .patch('/api/user/profile')
        .set('Authorization', `Bearer ${currentEmpToken}`)
        .send({
          nickname: 'Alex Employee Updated',
          contact_number: '081299887766',
          photo_url: 'data:image/png;base64,EMP_TEST_PHOTO_SAMPLE',
        });
      expect(patchRes.status).toBe(200);
      expect(patchRes.body.user.nickname).toBe('Alex Employee Updated');
      expect(patchRes.body.user.contact_number).toBeNull();
      expect(patchRes.body.user.photo_url).toBe('data:image/png;base64,EMP_TEST_PHOTO_SAMPLE');
    });

    it('synchronizes driver_profiles when a driver updates their user profile (Zero-PID)', async () => {
      const driverRes = await request(app)
        .patch('/api/user/profile')
        .set('Authorization', `Bearer ${currentDriverToken}`)
        .send({
          nickname: 'Budi Driver Pro',
          contact_number: '085511223344',
          photo_url: 'data:image/png;base64,DRIVER_PRO_PHOTO',
        });
      expect(driverRes.status).toBe(200);
      expect(driverRes.body.user.nickname).toBe('Budi Driver Pro');
      expect(driverRes.body.user.contact_number).toBeNull();

      // Check driver_profiles record in DB (Zero-PID: contact_number stays empty)
      const db = getDb();
      const drvProfile = db.prepare('SELECT full_name, contact_number, photo_url FROM driver_profiles WHERE full_name = ?').get('Budi Driver Pro') as any;
      expect(drvProfile).toBeDefined();
      expect(drvProfile.contact_number).toBe('');
      expect(drvProfile.photo_url).toBe('data:image/png;base64,DRIVER_PRO_PHOTO');
    });

    it('enforces secure password change rules with current password verification', async () => {
      // 1. Wrong current password
      const wrongCurrentRes = await request(app)
        .post('/api/user/change-password')
        .set('Authorization', `Bearer ${currentEmpToken}`)
        .send({
          current_password: 'WrongPassword123!',
          new_password: 'NewStrongPassword123!',
        });
      expect(wrongCurrentRes.status).toBe(400);
      expect(wrongCurrentRes.body.error).toMatch(/current password/i);

      // 2. Too short new password (< 6 chars)
      const shortPassRes = await request(app)
        .post('/api/user/change-password')
        .set('Authorization', `Bearer ${currentEmpToken}`)
        .send({
          current_password: 'Emp@123',
          new_password: '123',
        });
      expect(shortPassRes.status).toBe(400);
      expect(shortPassRes.body.error).toMatch(/at least 6 characters/i);

      // 3. Same as current password
      const samePassRes = await request(app)
        .post('/api/user/change-password')
        .set('Authorization', `Bearer ${currentEmpToken}`)
        .send({
          current_password: 'Emp@123',
          new_password: 'Emp@123',
        });
      expect(samePassRes.status).toBe(400);
      expect(samePassRes.body.error).toMatch(/different/i);

      // 4. Successful password change
      const successRes = await request(app)
        .post('/api/user/change-password')
        .set('Authorization', `Bearer ${currentEmpToken}`)
        .send({
          current_password: 'Emp@123',
          new_password: 'BrandNewSecret2026!',
        });
      expect(successRes.status).toBe(200);
      expect(successRes.body.success).toBe(true);

      // 5. Verify old password no longer works
      const oldLoginRes = await request(app)
        .post('/api/auth/login')
        .send({
          group_username: 'emp_alex',
          password: 'Emp@123',
        });
      expect(oldLoginRes.status).toBe(401);

      // 6. Verify new password logs in successfully
      const newLoginRes = await request(app)
        .post('/api/auth/login')
        .send({
          group_username: 'emp_alex',
          password: 'BrandNewSecret2026!',
        });
      expect(newLoginRes.status).toBe(200);
      expect(newLoginRes.body.token).toBeDefined();

      // Restore password back to Emp@123 for test hygiene (and adopt active token since older sessions are revoked on password change)
      const restoreRes = await request(app)
        .post('/api/user/change-password')
        .set('Authorization', `Bearer ${newLoginRes.body.token}`)
        .send({
          current_password: 'BrandNewSecret2026!',
          new_password: 'Emp@123',
        });
      expect(restoreRes.status).toBe(200);
      currentEmpToken = newLoginRes.body.token;
    });

    it('dynamically follows the real GPS coordinates of the active assigned driver on the fleet map', async () => {
      // 1. Driver posts live GPS ping to /api/location/ping
      const driverGpsPing = await request(app)
        .post('/api/location/ping')
        .set('Authorization', `Bearer ${currentDriverToken}`)
        .send({
          latitude: -6.175402,
          longitude: 106.827153,
          accuracy: 5.5,
          speed: 12.0,
          heading: 90.0,
        });
      expect([200, 201]).toContain(driverGpsPing.status);

      // 2. Query fleet map positions as Admin
      const fleetRes = await request(app)
        .get('/api/admin/fleet-map-positions')
        .set('Authorization', `Bearer ${currentAdminToken}`);
      expect(fleetRes.status).toBe(200);
      expect(Array.isArray(fleetRes.body.fleetPositions)).toBe(true);

      // 3. Find vehicle assigned to Budi (Vehicle #1 has dedicated driver Budi or assignment)
      const vehiclePos = fleetRes.body.fleetPositions.find(
        (p: any) => p.assigned_driver_name === 'Budi Driver Pro' || p.following_driver_name === 'Budi Driver Pro' || p.is_following_driver
      );
      expect(vehiclePos).toBeDefined();
      expect(vehiclePos.is_following_driver).toBe(true);
      expect(vehiclePos.latitude).toBeCloseTo(-6.175402, 4);
      expect(vehiclePos.longitude).toBeCloseTo(106.827153, 4);
    });

    describe('Ultra-Low Latency Real-Time Synchronization & Server-Sent Events (SSE)', () => {
      it('rejects unauthorized connection to /api/live/stream', async () => {
        const res = await request(app).get('/api/live/stream');
        expect(res.status).toBe(401);
      });

      it('immediately broadcasts live events upon trip submission and approval', async () => {
        const receivedEvents: any[] = [];
        const listener = (event: any) => {
          receivedEvents.push(event);
        };
        liveEvents.on('live_event', listener);

        try {
          // 1. Submit trip
          const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
          const subRes = await request(app)
            .post('/api/trips')
            .set('Authorization', `Bearer ${currentEmpToken}`)
            .send({
              vehicle_id: 1,
              purpose: 'Ultra-low latency live sync test',
              origin: 'Plant 1',
              destination: 'Head Office',
              start_time: `${tomorrow}T14:00:00Z`,
              end_time: `${tomorrow}T16:00:00Z`,
              passenger_count: 1,
            });
          expect(subRes.status).toBe(201);
          const tripId = subRes.body.tripId;

          // Verify TRIP_CREATED event broadcast
          const createdEvent = receivedEvents.find((e) => e.type === 'TRIP_CREATED' && e.data?.trip?.id === tripId);
          expect(createdEvent).toBeDefined();

          // 2. Admin approves trip
          const decRes = await request(app)
            .post(`/api/trips/${tripId}/decision`)
            .set('Authorization', `Bearer ${currentAdminToken}`)
            .send({
              decision: 'APPROVED',
              reason: 'Fast real-time approval',
            });
          expect(decRes.status).toBe(200);

          // Verify TRIP_APPROVED event broadcast with full enriched trip data
          const approvedEvent = receivedEvents.find((e) => e.type === 'TRIP_APPROVED' && e.data?.trip?.id === tripId);
          expect(approvedEvent).toBeDefined();
          expect(approvedEvent.data?.decision).toBe('APPROVED');
          expect(approvedEvent.data?.trip?.status).toBe('APPROVED');
          expect(approvedEvent.data?.trip?.requester_name).toBeDefined();
        } finally {
          liveEvents.removeListener('live_event', listener);
        }
      });
    });

    describe('Mandatory Booking Schedule, 2-Hour Advance Policy & Fleet Manager PIC Urgent Approval', () => {
      it('rejects booking with departure date in the past', async () => {
        const pastStart = new Date(Date.now() - 15 * 60000).toISOString();
        const futureEnd = new Date(Date.now() + 60 * 60000).toISOString();

        const res = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 1,
            purpose: 'Site Visit',
            origin: 'Tower A',
            destination: 'Depot B',
            start_time: pastStart,
            end_time: futureEnd,
            passenger_count: 1,
          });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/cannot be in the past/i);
      });

      it('rejects booking where return time is earlier than or equal to departure time', async () => {
        const futureStart = new Date(Date.now() + 180 * 60000).toISOString();
        const earlierEnd = new Date(Date.now() + 120 * 60000).toISOString();

        const res = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 1,
            purpose: 'Site Visit',
            origin: 'Tower A',
            destination: 'Depot B',
            start_time: futureStart,
            end_time: earlierEnd,
            passenger_count: 1,
          });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/(?:Return|End) time must be after (?:departure|start) time/i);
      });

      it('permits compliant advance booking (>= 2h lead time) with standard approval flow', async () => {
        // Book 4 hours in advance for 2 hours duration
        const start = new Date(Date.now() + 240 * 60000).toISOString();
        const end = new Date(Date.now() + 360 * 60000).toISOString();

        const res = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 2,
            purpose: 'Standard Advance Corporate Meeting',
            origin: 'Tower A',
            destination: 'Regional Office',
            start_time: start,
            end_time: end,
            passenger_count: 2,
          });

        expect(res.status).toBe(201);
        const tripId = res.body.tripId;

        const db = getDb();
        const row = db.prepare('SELECT is_urgent, urgent_reason FROM trip_requests WHERE id = ?').get(tripId) as any;
        expect(row.is_urgent).toBe(0);
        expect(row.urgent_reason).toBeNull();

        // Verify GET /api/trips returns urgent metadata accurately
        const getRes = await request(app)
          .get('/api/trips')
          .set('Authorization', `Bearer ${currentAdminToken}`);
        expect(getRes.status).toBe(200);
        const trip = getRes.body.trips.find((t: any) => t.id === tripId);
        expect(Boolean(trip.is_urgent)).toBe(false);
        expect(trip.requires_pic_urgent_approval).toBe(false);
      });

      it('rejects urgent booking (< 2h lead time) when no urgent justification is provided', async () => {
        // Book departing in 30 minutes with empty justification
        const shortStart = new Date(Date.now() + 30 * 60000).toISOString();
        const shortEnd = new Date(Date.now() + 90 * 60000).toISOString();

        const res = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 2,
            purpose: 'Trip',
            origin: 'Tower A',
            destination: 'Depot B',
            start_time: shortStart,
            end_time: shortEnd,
            passenger_count: 1,
            urgent_reason: '',
            notes: '',
          });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/2 hours/i);
        expect(res.body.error).toMatch(/urgent justification/i);
      });

      it('accepts urgent booking (< 2h) with justification, marks is_urgent = 1, and strictly requires Fleet Operation PIC approval', async () => {
        // Book departing in 45 minutes with explicit urgent justification
        const shortStart = new Date(Date.now() + 45 * 60000).toISOString();
        const shortEnd = new Date(Date.now() + 105 * 60000).toISOString();

        const createRes = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 3,
            purpose: 'Emergency Site Outage Investigation',
            origin: 'HQ Tower',
            destination: 'Cikarang Data Center',
            start_time: shortStart,
            end_time: shortEnd,
            passenger_count: 1,
            urgent_reason: 'Critical server outage requiring immediate hardware inspection',
          });

        expect(createRes.status).toBe(201);
        const tripId = createRes.body.tripId;

        // Verify database and API metadata
        const db = getDb();
        const row = db.prepare('SELECT is_urgent, urgent_reason FROM trip_requests WHERE id = ?').get(tripId) as any;
        expect(row.is_urgent).toBe(1);
        expect(row.urgent_reason).toBe('Critical server outage requiring immediate hardware inspection');

        const getRes = await request(app)
          .get('/api/trips')
          .set('Authorization', `Bearer ${picToken}`);
        expect(getRes.status).toBe(200);
        const trip = getRes.body.trips.find((t: any) => t.id === tripId);
        expect(Boolean(trip.is_urgent)).toBe(true);
        expect(trip.requires_pic_urgent_approval).toBe(true);
        expect(trip.urgent_reason).toContain('Critical server outage');

        // Step 0: If Head of WS Part (HWS) tries to approve BEFORE Fleet Operation PIC (FM) consents, it is rejected (strict hierarchy order)!
        const earlyHwsRes = await request(app)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${hwsToken}`)
          .send({
            decision: 'APPROVED',
            reason: 'Premature HWS attempt',
          });
        expect(earlyHwsRes.status).toBe(400);
        expect(earlyHwsRes.body.error).toContain('Fleet Operation PIC must consent first');

        // Step 1: Fleet Operation PIC (FM) consents first (Stage 1)
        const picDecisionRes = await request(app)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${picToken}`)
          .send({
            decision: 'APPROVED',
            reason: 'Fleet Operation PIC Stage 1 consent granted',
            driver_profile_id: 3,
          });
        expect(picDecisionRes.status).toBe(200);
        expect(picDecisionRes.body.status).toBe('PENDING_APPROVAL');
        expect(picDecisionRes.body.stage).toBe('AWAITING_HWS');
        expect(picDecisionRes.body.isFinal).toBe(false);

        // Step 2: Head Of WS Part (HWS) approves second (Stage 2) -> Final approval and dispatch succeeds!
        const hwsDecisionRes = await request(app)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${hwsToken}`)
          .send({
            decision: 'APPROVED',
            reason: 'HWS Stage 2 final approval',
          });
        expect(hwsDecisionRes.status).toBe(200);
        expect(hwsDecisionRes.body.status).toBe('APPROVED');
        expect(hwsDecisionRes.body.isFinal).toBe(true);

        // Verify trip decision history recorded urgent approval
        const finalGet = await request(app)
          .get('/api/trips')
          .set('Authorization', `Bearer ${currentAdminToken}`);
        const finalTrip = finalGet.body.trips.find((t: any) => t.id === tripId);
        expect(finalTrip.status).toBe('APPROVED');
        expect(finalTrip.decisions.some((d: any) => d.reason?.includes('[Urgent Request Approved by Fleet Operation PIC]'))).toBe(true);
      });

      it('allows Administrator to delegate and immediately authorize urgent trip if Fleet PIC is unavailable', async () => {
        const shortStart = new Date(Date.now() + 20 * 60000).toISOString();
        const shortEnd = new Date(Date.now() + 80 * 60000).toISOString();

        const createRes = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 4,
            purpose: 'Urgent VIP Client Pickup',
            origin: 'Airport T3',
            destination: 'Headquarters',
            start_time: shortStart,
            end_time: shortEnd,
            passenger_count: 2,
            urgent_reason: 'Flight arrived early, client waiting at gate',
          });

        expect(createRes.status).toBe(201);
        const tripId = createRes.body.tripId;

        // Admin delegates and approves with available driver 4
        const adminDecision = await request(app)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${currentAdminToken}`)
          .send({
            decision: 'APPROVED',
            reason: 'Admin emergency executive delegation',
            driver_profile_id: 4,
          });

        expect(adminDecision.status).toBe(200);
        expect(adminDecision.body.status).toBe('APPROVED');
        expect(adminDecision.body.isFinal).toBe(true);
      });
    });

    describe('GoCar UI/UX Reference in Samsung Blue & White and Black & White Palette', () => {
      it('implements GoCar Reference UI components in Samsung Blue (#0072de) & Black (#0a0a0a) with zero green hex codes in user UI', () => {
        const fs = require('fs');
        const path = require('path');

        const tokensCss = fs.readFileSync(path.join(process.cwd(), 'src/styles/tokens.css'), 'utf8');
        const appCss = fs.readFileSync(path.join(process.cwd(), 'src/styles/app.css'), 'utf8');
        const appTsx = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
        const routeFieldsTsx = fs.readFileSync(path.join(process.cwd(), 'src/components/RouteFields.tsx'), 'utf8');
        const mapViewTsx = fs.readFileSync(path.join(process.cwd(), 'src/components/MapView.tsx'), 'utf8');

        // Verify Samsung Blue & Black tokens
        expect(tokensCss).toContain('--color-primary: #0072de');
        expect(tokensCss).toContain('--color-status-green-bg: #ebf5ff');
        expect(tokensCss).toContain('--color-status-green-fg: #005bb5');

        // Verify GoCar Reference classes exist in app.css
        expect(appCss).toContain('.gf-gocar-hero');
        expect(appCss).toContain('.gf-gocar-onetap-card');
        expect(appCss).toContain('.gf-pickup-up-circle');
        expect(appCss).toContain('.gf-dest-ring-dot');
        expect(appCss).toContain('.gf-action-pill-outlined');
        expect(appCss).toContain('.gf-pickup-spot-row');
        expect(appCss).toContain('.gf-gocar-book-cta');
        expect(appCss).toContain('.gf-sublocation-band');

        // Verify RouteFields uses Pickup Up-Circle & Destination Ring-Dot
        expect(routeFieldsTsx).toContain('gf-pickup-up-circle');
        expect(routeFieldsTsx).toContain('gf-dest-ring-dot');

        // Verify zero green hex codes in App.tsx, RouteFields.tsx, MapView.tsx, tokens.css, app.css
        const forbiddenGreenRegex = /#0aa211|#09ba11|#0cb417|#059669|#10b981|#16a34a|#065f46|#166534|#f0fdf4|#dcfce7|#ecfdf5|#bbf7d0/i;
        expect(forbiddenGreenRegex.test(appTsx)).toBe(false);
        expect(forbiddenGreenRegex.test(routeFieldsTsx)).toBe(false);
        expect(forbiddenGreenRegex.test(mapViewTsx)).toBe(false);
        expect(forbiddenGreenRegex.test(tokensCss)).toBe(false);
        expect(forbiddenGreenRegex.test(appCss)).toBe(false);

        // Verify all key booking flow IDs remain intact
        expect(appTsx).toContain('id="home-where-to-btn"');
        expect(appTsx).toContain('id="route-continue-btn"');
        expect(appTsx).toContain('id="vehicle-continue-btn"');
        expect(appTsx).toContain('id="submit-booking-btn"');
        expect(appTsx).toContain('id="schedule-start"');
        expect(appTsx).toContain('id="schedule-end"');
        expect(appTsx).toContain('id="inline-trip-purpose-input"');
      });
    });

    describe('Bug Fixes: Fast Maps, Nationwide Indonesian Geocoding, Zero Trip Pricing & Reservation Modes', () => {
      it('configures fast map CDN, CSP directives, preconnect hints, and Canvas rendering', async () => {
        const fs = require('fs');
        const path = require('path');

        const res = await request(app).get('/api/health');
        expect(res.headers['content-security-policy']).toContain('basemaps.cartocdn.com');
        expect(res.headers['content-security-policy']).toContain('photon.komoot.io');
        expect(res.headers['content-security-policy']).toContain('router.project-osrm.org');

        const indexHtml = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
        expect(indexHtml).toContain('basemaps.cartocdn.com');
        expect(indexHtml).toContain('rel="preconnect"');

        const mapViewTsx = fs.readFileSync(path.join(process.cwd(), 'src/components/MapView.tsx'), 'utf8');
        expect(mapViewTsx).toContain('rastertiles/voyager');
        expect(mapViewTsx).toContain('OSM_FALLBACK_TILE_URL');
        expect(mapViewTsx).toMatch(/preferCanvas:\s*(false|true)/);
        expect(mapViewTsx).toContain('ResizeObserver');
      });

      it('indexes nationwide Indonesian cities/landmarks and expands Indonesian abbreviations accurately', async () => {
        const { searchIndonesianPois } = await import('../src/server/indonesian-pois.ts');

        const surabayaMatches = searchIndonesianPois('sby');
        expect(surabayaMatches.length).toBeGreaterThan(0);
        expect(surabayaMatches.some((p) => p.name.toLowerCase().includes('surabaya'))).toBe(true);

        const iknMatches = searchIndonesianPois('ikn');
        expect(iknMatches.some((p) => p.name.includes('Nusantara'))).toBe(true);

        const makassarMatches = searchIndonesianPois('mks');
        expect(makassarMatches.some((p) => p.name.includes('Makassar'))).toBe(true);

        const baliMatches = searchIndonesianPois('Denpasar');
        expect(baliMatches.some((p) => p.name.includes('Denpasar') || p.name.includes('Ngurah Rai'))).toBe(true);

        const jayapuraMatches = searchIndonesianPois('Jayapura');
        expect(jayapuraMatches.some((p) => p.name.includes('Jayapura') || p.name.includes('Sentani'))).toBe(true);

        const geoRes = await request(app)
          .get('/api/geocode/search?q=Surabaya')
          .set('Authorization', `Bearer ${currentEmpToken}`);
        expect(geoRes.status).toBe(200);
        expect(Array.isArray(geoRes.body.results)).toBe(true);
        expect(geoRes.body.results.length).toBeGreaterThan(0);
        expect(
          geoRes.body.results.some((r: any) => String(r.name).toLowerCase().includes('surabaya') || String(r.address).toLowerCase().includes('surabaya'))
        ).toBe(true);
      });

      it('removes all passenger trip pricing from booking UI while preserving Admin IDR expense ledgers', () => {
        const fs = require('fs');
        const path = require('path');

        const appTsx = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
        expect(appTsx).not.toContain('0 IDR');
        expect(appTsx).not.toContain('Rp150.500');
        expect(appTsx).not.toContain('Rp148.000');
        expect(appTsx).not.toContain('Rp139.500');
        expect(appTsx).not.toContain('CORP PASS');
        expect(appTsx).not.toContain('title="Charge to"');

        // Summary Department & Driver row and custom address fallback exist
        expect(appTsx).toContain('id="summary-charge-row"');
        expect(appTsx).toContain('Department & Driver');
        expect(appTsx).toContain('Use typed address:');

        // Reservation mode UI controls present (Standard Trip, Round Trip, Full Day) without preset chips
        expect(appTsx).toContain('id={`reservation-mode-${mode.id.toLowerCase()}`}');
        expect(appTsx).toContain('id="schedule-return-pickup"');
        expect(appTsx).toContain('Standard Trip');
        expect(appTsx).toContain('Round Trip');
        expect(appTsx).toContain('Full Day');
        expect(appTsx).not.toContain('In 2h (Standard)');
        expect(appTsx).not.toContain('Urgent Now (+15m)');

        // Admin IDR reporting ledger strictly preserved
        expect(appTsx).toContain('export function formatIdr');
        expect(appTsx).toContain('Comprehensive Energy & Operating Expense Ledger (IDR)');
        expect(appTsx).toContain('TOTAL OPERATING COST (IDR)');
      });

      it('validates and creates DROP_AND_PICKUP and FULL_DAY reservations end-to-end with conflict locking', async () => {
        const day10Base = Date.now() + 10 * 86400_000;
        const depIso = new Date(day10Base).toISOString();
        const invalidEarlyRpIso = new Date(day10Base - 30 * 60_000).toISOString();
        const validRpIso = new Date(day10Base + 3 * 3600_000).toISOString();
        const validEndIso = new Date(day10Base + 4 * 3600_000).toISOString();

        // 1. Invalid reservation_type
        const invalidModeRes = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 2,
            purpose: 'Invalid Reservation Mode Check',
            origin: 'Head Office - SCBD District 8',
            destination: 'ICE BSD',
            start_time: depIso,
            end_time: validEndIso,
            reservation_type: 'INVALID_MODE',
          });
        expect(invalidModeRes.status).toBe(400);

        // 2. Missing return_pickup_time for DROP_AND_PICKUP
        const missingRpRes = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 2,
            purpose: 'Event Drop Missing Return Pickup',
            origin: 'Head Office - SCBD District 8',
            destination: 'ICE BSD',
            start_time: depIso,
            end_time: validEndIso,
            reservation_type: 'DROP_AND_PICKUP',
          });
        expect(missingRpRes.status).toBe(400);

        // 3. return_pickup_time <= start_time rejected
        const earlyRpRes = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 2,
            purpose: 'Event Drop Early Return Pickup',
            origin: 'Head Office - SCBD District 8',
            destination: 'ICE BSD',
            start_time: depIso,
            end_time: validEndIso,
            reservation_type: 'DROP_AND_PICKUP',
            return_pickup_time: invalidEarlyRpIso,
          });
        expect(earlyRpRes.status).toBe(400);

        // 4. end_time < return_pickup_time rejected
        const lateRpRes = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 2,
            purpose: 'Event Drop Return Before Pickup',
            origin: 'Head Office - SCBD District 8',
            destination: 'ICE BSD',
            start_time: depIso,
            end_time: validRpIso,
            reservation_type: 'DROP_AND_PICKUP',
            return_pickup_time: validEndIso,
          });
        expect(lateRpRes.status).toBe(400);

        // 5. Valid DROP_AND_PICKUP succeeds
        const validDropRes = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 2,
            purpose: 'Conference Drop & Pick Up After Event',
            origin: 'Head Office - SCBD District 8',
            destination: 'Indonesia Convention Exhibition (ICE BSD)',
            start_time: depIso,
            end_time: validEndIso,
            reservation_type: 'DROP_AND_PICKUP',
            return_pickup_time: validRpIso,
            passenger_count: 2,
          });
        expect(validDropRes.status).toBe(201);
        const dropTripId = validDropRes.body.tripId;

        const tripsGet = await request(app)
          .get('/api/trips')
          .set('Authorization', `Bearer ${currentAdminToken}`);
        expect(tripsGet.status).toBe(200);
        const dropTrip = tripsGet.body.trips.find((t: any) => t.id === dropTripId);
        expect(dropTrip).toBeDefined();
        expect(dropTrip.reservation_type).toBe('DROP_AND_PICKUP');
        expect(dropTrip.return_pickup_time).toBe(validRpIso);

        // Driver dispatch view includes reservation_type and return_pickup_time
        const dispatchRes = await request(app)
          .get('/api/driver/dispatches')
          .set('Authorization', `Bearer ${currentAdminToken}`);
        expect(dispatchRes.status).toBe(200);
        const dropDispatch = dispatchRes.body.dispatches.find((d: any) => d.trip_request_id === dropTripId);
        expect(dropDispatch).toBeDefined();
        expect(dropDispatch.reservation_type).toBe('DROP_AND_PICKUP');
        expect(dropDispatch.return_pickup_time).toBe(validRpIso);

        // 6. FULL_DAY reservation creation + overlapping slot conflict protection
        const day12Start = new Date(Date.now() + 12 * 86400_000);
        day12Start.setHours(8, 0, 0, 0);
        const day12End = new Date(day12Start);
        day12End.setHours(20, 0, 0, 0);

        const fullDayRes = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 3,
            purpose: 'Full Day Plant Tour & Audit',
            origin: 'Manufacturing Plant 1',
            destination: 'Manufacturing Plant 2',
            start_time: day12Start.toISOString(),
            end_time: day12End.toISOString(),
            reservation_type: 'FULL_DAY',
            passenger_count: 3,
          });
        expect(fullDayRes.status).toBe(201);
        const fullDayId = fullDayRes.body.tripId;

        const db = getDb();
        const fdRow = db.prepare('SELECT reservation_type, return_pickup_time FROM trip_requests WHERE id = ?').get(fullDayId) as any;
        expect(fdRow.reservation_type).toBe('FULL_DAY');
        expect(fdRow.return_pickup_time).toBeNull();

        // Overlapping midday booking on vehicle 3 is blocked (409)
        const midStart = new Date(day12Start.getTime() + 4 * 3600_000).toISOString();
        const midEnd = new Date(day12Start.getTime() + 6 * 3600_000).toISOString();
        const conflictRes = await request(app)
          .post('/api/trips')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            vehicle_id: 3,
            purpose: 'Conflicting Midday Trip',
            origin: 'Central Fleet Pool',
            destination: 'SCBD',
            start_time: midStart,
            end_time: midEnd,
            reservation_type: 'ONE_WAY',
          });
        expect(conflictRes.status).toBe(409);
      });
    });

    describe('13th Official Group (Driver G) & Existing DB Auto-Migration', () => {
      it('seeds 13 official groups including Driver G, upgrades an existing 12-group SQLite DB idempotently, and defaults DRV accounts to Driver G', async () => {
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const { createDatabaseEngine } = await import('../src/server/sqlite-compat.ts');
        const { COMPANY_GROUPS } = await import('../src/server/db.ts');

        expect(COMPANY_GROUPS).toHaveLength(13);
        expect(COMPANY_GROUPS[12]).toEqual(['Driver G', 'DRV']);

        // 1. Public groups returns 13 official groups with Driver G last
        const pubRes = await request(app).get('/api/public/groups');
        expect(pubRes.status).toBe(200);
        expect(pubRes.body.groups).toHaveLength(13);
        const drvGroup = pubRes.body.groups.find((g: any) => g.code === 'DRV');
        expect(drvGroup).toBeDefined();
        expect(drvGroup.name).toBe('Driver G');

        // 2. Creating a DRV user or Driver Profile without explicit department_id defaults to Driver G
        const drvUserRes = await request(app)
          .post('/api/users')
          .set('Authorization', `Bearer ${currentAdminToken}`)
          .send({
            nickname: 'Tono Driver',
            group_username: 'drv_tono_auto',
            password: 'Password123',
            role: 'DRV',
          });
        expect(drvUserRes.status).toBe(201);
        expect(drvUserRes.body.user.department_id).toBe(drvGroup.id);

        const drvProfileRes = await request(app)
          .post('/api/drivers')
          .set('Authorization', `Bearer ${currentAdminToken}`)
          .send({
            full_name: 'Surya Auto Group',
            licence_number: 'SIM-A-DRV-888',
            licence_class: 'A',
            licence_expiry: '2029-12-31',
          });
        expect(drvProfileRes.status).toBe(201);
        expect(drvProfileRes.body.driver.department_id).toBe(drvGroup.id);
        expect(drvProfileRes.body.driver.department_name).toBe('Driver G');

        // 3. Simulate an existing 12-group production SQLite DB (missing Driver G) and reopen via getDb(tmpPath)
        const tmpDbPath = path.join(os.tmpdir(), `gf-driver-group-mig-${Date.now()}.sqlite`);
        try {
          const legacyDb = createDatabaseEngine(tmpDbPath);
          legacyDb.exec(`
            CREATE TABLE departments (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              name TEXT NOT NULL UNIQUE,
              code TEXT NOT NULL UNIQUE,
              is_active INTEGER NOT NULL DEFAULT 1,
              created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
          `);
          const ins = legacyDb.prepare('INSERT INTO departments (name, code) VALUES (?, ?)');
          for (const [name, code] of COMPANY_GROUPS.slice(0, 12)) {
            ins.run(name, code);
          }
          expect((legacyDb.prepare('SELECT COUNT(*) as c FROM departments').get() as { c: number }).c).toBe(12);
          legacyDb.close();

          const upgradedFirst = getDb(tmpDbPath);
          const rowsAfterUpgrade = upgradedFirst.prepare('SELECT id, name, code FROM departments ORDER BY id ASC').all() as Array<{ id: number; name: string; code: string }>;
          expect(rowsAfterUpgrade).toHaveLength(13);
          expect(rowsAfterUpgrade[12].name).toBe('Driver G');
          expect(rowsAfterUpgrade[12].code).toBe('DRV');
          upgradedFirst.close();

          // Reopening a second time remains idempotent (still 13 rows, no duplicate error)
          const upgradedSecond = getDb(tmpDbPath);
          const rowsSecondOpen = upgradedSecond.prepare('SELECT id, name, code FROM departments ORDER BY id ASC').all() as Array<{ id: number; name: string; code: string }>;
          expect(rowsSecondOpen).toHaveLength(13);
          upgradedSecond.close();
        } finally {
          for (const suffix of ['', '-wal', '-shm']) {
            try {
              fs.rmSync(`${tmpDbPath}${suffix}`, { force: true });
            } catch {}
          }
        }
      });

      it('auto-reactivates Driver G if deactivated, sends no-store cache headers, and allows ADM profile group change while blocking EMP', async () => {
        const db = getDb();
        const drvRow = db.prepare("SELECT id FROM departments WHERE code = 'DRV'").get() as { id: number };
        expect(drvRow).toBeDefined();

        // Simulate a DB state where Driver G was deactivated (is_active = 0)
        db.prepare('UPDATE departments SET is_active = 0 WHERE id = ?').run(drvRow.id);

        const pubRes = await request(app).get('/api/public/groups');
        expect(pubRes.status).toBe(200);
        expect(String(pubRes.headers['cache-control'] || '')).toContain('no-store');
        const restoredPublic = pubRes.body.groups.find((g: any) => g.id === drvRow.id);
        expect(restoredPublic).toBeDefined();
        expect(restoredPublic.is_active).toBe(1);
        expect(restoredPublic.name).toBe('Driver G');

        // Also verify /api/departments ensures active Driver G and disables caching
        db.prepare('UPDATE departments SET is_active = 0 WHERE id = ?').run(drvRow.id);
        const deptRes = await request(app)
          .get('/api/departments')
          .set('Authorization', `Bearer ${currentAdminToken}`);
        expect(deptRes.status).toBe(200);
        expect(String(deptRes.headers['cache-control'] || '')).toContain('no-store');
        const restoredDept = deptRes.body.departments.find((g: any) => g.id === drvRow.id);
        expect(restoredDept?.is_active).toBe(1);

        // Non-ADM (EMP) sending department_id in PATCH /api/user/profile must have it ignored
        const empMeBefore = await request(app)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${currentEmpToken}`);
        const empDeptBefore = empMeBefore.body.user.department_id;

        const empPatch = await request(app)
          .patch('/api/user/profile')
          .set('Authorization', `Bearer ${currentEmpToken}`)
          .send({
            nickname: empMeBefore.body.user.nickname,
            department_id: drvRow.id,
          });
        expect(empPatch.status).toBe(200);
        expect(empPatch.body.user.department_id).toBe(empDeptBefore);

        // ADM can update their own assigned group via PATCH /api/user/profile
        const admPatch = await request(app)
          .patch('/api/user/profile')
          .set('Authorization', `Bearer ${currentAdminToken}`)
          .send({ department_id: drvRow.id });
        expect(admPatch.status).toBe(200);
        expect(admPatch.body.user.department_id).toBe(drvRow.id);
        expect(admPatch.body.user.department_name).toBe('Driver G');

        // Restore ADM back to Group #1
        const admRestore = await request(app)
          .patch('/api/user/profile')
          .set('Authorization', `Bearer ${currentAdminToken}`)
          .send({ department_id: 1 });
        expect(admRestore.status).toBe(200);
        expect(admRestore.body.user.department_id).toBe(1);

        // Verify Driver G deleted or missing before FACTORY_RESET gets recreated cleanly
        const tempApp = createApp();
        resetDbForTesting(':memory:');
        const memDb = getDb();
        const memLogin = await request(tempApp)
          .post('/api/auth/login')
          .send({ group_username: 'admin', password: 'Admin@123' });
        expect(memLogin.status).toBe(200);

        memDb.prepare("UPDATE departments SET is_active = 0 WHERE code = 'DRV'").run();
        const factoryResetRes = await request(tempApp)
          .post('/api/admin/system/reset-data')
          .set('Authorization', `Bearer ${memLogin.body.token}`)
          .send({ mode: 'FACTORY_RESET', confirmation_code: 'RESET' });
        expect(factoryResetRes.status).toBe(200);

        const afterResetDrv = memDb.prepare("SELECT is_active, name FROM departments WHERE code = 'DRV'").get() as { is_active: number; name: string };
        expect(afterResetDrv.is_active).toBe(1);
        expect(afterResetDrv.name).toBe('Driver G');
      });
    });

    describe('Production Error Resilience & Post-Reset Persistence (No 500 HTML Pages)', () => {
      it('handles FACTORY_RESET cleanly (including self-referenced documents) and stays clean across restart with AUTO_SEED_DEMO=true', async () => {
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const { seedDemoFixtures, hashPassword } = await import('../src/server/db.ts');

        const tmpDbPath = path.join(os.tmpdir(), `gf-factory-restart-${Date.now()}.sqlite`);
        const prevAutoSeed = process.env.AUTO_SEED_DEMO;

        try {
          process.env.AUTO_SEED_DEMO = 'true';

          // 1. Fresh DB with AUTO_SEED_DEMO=true seeds cleanly and boots admin + demo vehicles
          const db1 = getDb(tmpDbPath);
          expect((db1.prepare('SELECT COUNT(*) as c FROM vehicles').get() as { c: number }).c).toBe(8);
          expect((db1.prepare('SELECT COUNT(*) as c FROM driver_profiles').get() as { c: number }).c).toBe(4);
          db1.close();

          // 2. Simulate FACTORY_RESET via API on a fresh :memory: DB containing versioned documents (self-FK replaced_by_id)
          const resetApp = createApp();
          resetDbForTesting(':memory:');
          const memDb = getDb();
          const adm = memDb.prepare("SELECT id FROM users WHERE role = 'ADM' LIMIT 1").get() as { id: number };
          const doc1 = memDb
            .prepare(
              `INSERT INTO documents (entity_type, entity_id, doc_type, file_name, mime_type, size_bytes, content_base64, uploaded_by)
               VALUES ('VEHICLE', 1, 'Registration', 'v1.pdf', 'application/pdf', 10, 'dGVzdA==', ?)`
            )
            .run(adm.id);
          const doc2 = memDb
            .prepare(
              `INSERT INTO documents (entity_type, entity_id, doc_type, file_name, mime_type, size_bytes, content_base64, version_number, uploaded_by)
               VALUES ('VEHICLE', 1, 'Registration', 'v2.pdf', 'application/pdf', 10, 'dGVzdA==', 2, ?)`
            )
            .run(adm.id);
          memDb.prepare('UPDATE documents SET replaced_by_id = ? WHERE id = ?').run(Number(doc2.lastInsertRowid), Number(doc1.lastInsertRowid));

          const admLogin = await request(resetApp)
            .post('/api/auth/login')
            .send({ group_username: 'admin', password: 'Admin@123' });
          expect(admLogin.status).toBe(200);

          const factoryRes = await request(resetApp)
            .post('/api/admin/system/reset-data')
            .set('Authorization', `Bearer ${admLogin.body.token}`)
            .send({ mode: 'FACTORY_RESET', confirmation_code: 'RESET' });
          expect(factoryRes.status).toBe(200);
          expect(factoryRes.body.success).toBe(true);

          const suppressedRow = memDb
            .prepare("SELECT value FROM system_settings WHERE key = 'demo_seed_suppressed'")
            .get() as { value: string } | undefined;
          expect(suppressedRow?.value).toBe('1');

          // Calling seedDemoFixtures without { force: true } after reset must NO-OP cleanly without throwing FK errors
          expect(() => seedDemoFixtures(memDb)).not.toThrow();
          expect((memDb.prepare('SELECT COUNT(*) as c FROM vehicles').get() as { c: number }).c).toBe(0);

          // 3. Simulate restarting Node server against persistent disk DB where sqlite_sequence is > 20 and demo_seed_suppressed=1
          const db2 = getDb(tmpDbPath);
          db2.exec(`
            DROP TRIGGER IF EXISTS prevent_approval_decision_delete;
            DROP TRIGGER IF EXISTS prevent_approval_decision_update;
            DROP TRIGGER IF EXISTS prevent_assignment_delete;
          `);
          db2.prepare('DELETE FROM trip_events').run();
          db2.prepare('DELETE FROM location_reports').run();
          db2.prepare('DELETE FROM assignments').run();
          db2.prepare('DELETE FROM booking_history').run();
          db2.prepare('DELETE FROM approval_decisions').run();
          db2.prepare('DELETE FROM bookings').run();
          db2.prepare('DELETE FROM fuel_records').run();
          db2.prepare('DELETE FROM ev_charging_records').run();
          db2.prepare('DELETE FROM maintenance_records').run();
          db2.prepare('DELETE FROM expenses').run();
          db2.prepare('DELETE FROM trip_requests').run();
          db2.prepare('UPDATE vehicles SET default_driver_id = NULL').run();
          db2.prepare('DELETE FROM vehicles').run();
          db2.prepare('DELETE FROM driver_profiles').run();
          db2.prepare("DELETE FROM users WHERE role != 'ADM'").run();
          db2.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('demo_seed_suppressed', '1')").run();
          // Bump users sequence beyond hardcoded legacy IDs (to prove bumped sequences never crash forced seeding either)
          const bumpedUser = db2
            .prepare(
              `INSERT INTO users (nickname, group_username, password_hash, role, is_department_admin, department_id, approval_status, is_active)
               VALUES ('Temp', 'tmp_bump', ?, 'EMP', 0, 1, 'APPROVED', 1)`
            )
            .run(hashPassword('Temp@123'));
          db2.prepare('DELETE FROM users WHERE id = ?').run(Number(bumpedUser.lastInsertRowid));
          db2.close();

          // Reopen with AUTO_SEED_DEMO=true: must boot without FK crash and remain cleanly reset
          const dbAfterRestart = getDb(tmpDbPath);
          expect((dbAfterRestart.prepare('SELECT COUNT(*) as c FROM vehicles').get() as { c: number }).c).toBe(0);
          expect((dbAfterRestart.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c).toBe(1);

          // Even forced re-seed with bumped autoincrement sequences must succeed cleanly using dynamic IDs
          expect(() => seedDemoFixtures(dbAfterRestart, { force: true })).not.toThrow();
          expect((dbAfterRestart.prepare('SELECT COUNT(*) as c FROM vehicles').get() as { c: number }).c).toBe(8);
          expect((dbAfterRestart.prepare('SELECT COUNT(*) as c FROM driver_profiles').get() as { c: number }).c).toBe(4);
          expect((dbAfterRestart.prepare('SELECT COUNT(*) as c FROM trip_requests').get() as { c: number }).c).toBe(6);
          dbAfterRestart.close();
        } finally {
          if (prevAutoSeed === undefined) {
            delete process.env.AUTO_SEED_DEMO;
          } else {
            process.env.AUTO_SEED_DEMO = prevAutoSeed;
          }
          for (const suffix of ['', '-wal', '-shm']) {
            try {
              fs.rmSync(`${tmpDbPath}${suffix}`, { force: true });
            } catch {}
          }
        }
      });

      it('returns structured JSON (never HTML 500) on malformed JSON, multi-byte UTF-8 tokens, corrupt cookies, and internal route errors under NODE_ENV=production', async () => {
        const { verifyPassword } = await import('../src/server/db.ts');
        const { verifySignedToken } = await import('../src/server/auth.ts');
        resetDbForTesting(':memory:');
        const prodApp = createApp();
        const prevNodeEnv = process.env.NODE_ENV;

        try {
          process.env.NODE_ENV = 'production';

          // 1. Multi-byte UTF-8 token (64 UTF-16 code units = 128 UTF-8 bytes) that previously threw RangeError in timingSafeEqual
          const multiByteSig = '😀'.repeat(32);
          expect(multiByteSig.length).toBe(64);
          expect(verifySignedToken(`sess123.1.${multiByteSig}`)).toBeNull();
          const tokenRes = await request(prodApp)
            .get(`/api/auth/me?token=${encodeURIComponent(`sess123.1.${multiByteSig}`)}`);
          expect(tokenRes.status).toBe(401);
          expect(tokenRes.headers['content-type']).toContain('application/json');
          expect(tokenRes.body.error).toBeDefined();

          // 2. Malformed URL-encoded cookie header must return 401 JSON (never URIError 500)
          const cookieRes = await request(prodApp)
            .get('/api/auth/me')
            .set('Cookie', 'fms_session=%E0%A4%A; other=1');
          expect(cookieRes.status).toBe(401);
          expect(cookieRes.headers['content-type']).toContain('application/json');

          // 3. Malformed JSON request payload must return 400 JSON (never HTML 500)
          const badJsonRes = await request(prodApp)
            .post('/api/auth/login')
            .set('Content-Type', 'application/json')
            .send('{"group_username": "admin",');
          expect(badJsonRes.status).toBe(400);
          expect(badJsonRes.headers['content-type']).toContain('application/json');
          expect(badJsonRes.body.code).toBe('INVALID_JSON');

          // 4. Malformed stored password hash must return false cleanly
          expect(verifyPassword('Admin@123', 'corrupt-hash-without-colon')).toBe(false);
          expect(verifyPassword('Admin@123', 'salt:zzzz_non_hex')).toBe(false);

          // 5. Internal unexpected DB error inside an API route must return structured JSON 500 (never HTML)
          const db = getDb();
          const origPrepare = db.prepare.bind(db);
          (db as any).prepare = () => {
            throw new Error('Simulated production SQLite I/O fault');
          };
          try {
            const errRes = await request(prodApp).get('/api/public/groups');
            expect(errRes.status).toBe(500);
            expect(errRes.headers['content-type']).toContain('application/json');
            expect(errRes.body.error).toBe('Internal server error');
            expect(errRes.body.error).not.toContain('SQLite');
          } finally {
            (db as any).prepare = origPrepare;
          }

          // 6. Analytics and executive PDF handle anomalous non-ISO timestamps gracefully
          const adminLogin = await request(prodApp)
            .post('/api/auth/login')
            .send({ group_username: 'admin', password: 'Admin@123' });
          expect(adminLogin.status).toBe(200);

          db.prepare(
            `INSERT INTO trip_requests (requester_id, department_id, vehicle_id, purpose, origin, destination, start_time, end_time, status, actual_start_time, actual_end_time)
             VALUES (1, 1, 1, 'Edge Date Audit', 'HQ', 'Site', 'invalid-date', 'invalid-date', 'COMPLETED', 'not-iso', '')`
          ).run();

          const analyticsRes = await request(prodApp)
            .get('/api/analytics/usage')
            .set('Authorization', `Bearer ${adminLogin.body.token}`);
          expect(analyticsRes.status).toBe(200);
        } finally {
          if (prevNodeEnv === undefined) {
            delete process.env.NODE_ENV;
          } else {
            process.env.NODE_ENV = prevNodeEnv;
          }
        }
      });
    });

    describe('Bug Fixes: High-Definition Satellite/Terrain Maps, Google Translate CSP & Multi-Device Responsive UI', () => {
      it('configures CSP to permit Google Translate scripts, styles, frames, fonts, and connects alongside Google Maps tiles', async () => {
        const res = await request(app).get('/api/health');
        expect(res.status).toBe(200);

        const csp = res.headers['content-security-policy'];
        expect(csp).toBeDefined();

        // 1. Google Translate element script, evaluation, and gstatic origins
        expect(csp).toContain('https://translate.google.com');
        expect(csp).toContain('https://translate.googleapis.com');
        expect(csp).toContain('https://translate-pa.googleapis.com');
        expect(csp).toContain('https://www.gstatic.com');
        expect(csp).toContain("'unsafe-eval'");

        // 2. Styles and fonts
        expect(csp).toContain('https://fonts.googleapis.com');
        expect(csp).toContain('font-src');
        expect(csp).toContain('https://fonts.gstatic.com');

        // 3. Iframe and connect
        expect(csp).toContain('frame-src');
        expect(csp).toContain('https://translate.google.com https://translate.googleapis.com');
        expect(csp).toContain('connect-src');
        expect(csp).toContain('https://translate.googleapis.com');

        // 4. Tiles img-src permissions (Google tiles, Carto, Esri, OSM)
        expect(csp).toContain('https://*.google.com');
        expect(csp).toContain('https://*.basemaps.cartocdn.com');
        expect(csp).toContain('https://server.arcgisonline.com');
      });

      it('validates Google Hybrid Satellite and Topographic Terrain map layers with automatic failover URLs', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const mapViewContent = fs.readFileSync(path.resolve(__dirname, '../src/components/MapView.tsx'), 'utf-8');

        // Satellite layer configuration
        expect(mapViewContent).toContain("name: 'Satellite'");
        expect(mapViewContent).toContain("'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}'");
        expect(mapViewContent).toContain('maxZoom: 21');
        expect(mapViewContent).toContain("subdomains: ['0', '1', '2', '3']");

        // Terrain layer configuration
        expect(mapViewContent).toContain("name: 'Terrain'");
        expect(mapViewContent).toContain("'https://mt{s}.google.com/vt/lyrs=p&x={x}&y={y}&z={z}'");
        expect(mapViewContent).toContain('maxZoom: 20');

        // Automatic failover URLs
        expect(mapViewContent).toContain("SATELLITE_FALLBACK_TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'");
        expect(mapViewContent).toContain("TERRAIN_FALLBACK_TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'");
        expect(mapViewContent).toContain("OSM_FALLBACK_TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'");
      });

      it('verifies responsive layout CSS eliminating navigation deadzones, preventing translation offset, and styling map controls', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const cssContent = fs.readFileSync(path.resolve(__dirname, '../src/styles/app.css'), 'utf-8');

        // 1. Navigation breakpoint harmonization at 768px (eliminates 640px-820px deadzone)
        expect(cssContent).toContain('@container gfapp (max-width: 767px)');
        expect(cssContent).toContain('@container gfapp (min-width: 768px) and (max-width: 1023px)');
        expect(cssContent).toContain('@container gfapp (min-width: 1024px)');

        // 2. Google Translate body offset and banner suppression
        expect(cssContent).toContain('top: 0 !important;');
        expect(cssContent).toContain('.goog-te-banner-frame');
        expect(cssContent).toContain('display: none !important;');

        // 3. Map overlay responsive classes
        expect(cssContent).toContain('.gf-map-layer-pill-group');
        expect(cssContent).toContain('.gf-map-layer-btn');
        expect(cssContent).toContain('.gf-map-overlay-actions');

        // 4. Ride layout calculated height without 64px overflow
        expect(cssContent).toContain('height: calc(100dvh - 64px);');
        expect(cssContent).toContain('margin-top: 64px;');
      });

      it('verifies mobile UI decluttering, back-button separation, topbar dark contrast, and redundant card removal', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const cssContent = fs.readFileSync(path.resolve(__dirname, '../src/styles/app.css'), 'utf-8');
        const bottomSheetContent = fs.readFileSync(path.resolve(__dirname, '../src/components/BottomSheet.tsx'), 'utf-8');
        const mapViewContent = fs.readFileSync(path.resolve(__dirname, '../src/components/MapView.tsx'), 'utf-8');

        // 1. Back button non-collision with layer switcher
        expect(cssContent).toContain('.gf-map-layer-switcher.has-back-btn');
        expect(cssContent).toContain('left: 54px !important;');
        expect(mapViewContent).toContain("className={`gf-map-layer-switcher ${showBackButton ? 'has-back-btn' : ''}`}");

        // 2. Guaranteed topbar contrast in dark mode
        expect(cssContent).toContain(":root[data-theme='dark'] .gf-embedded-topbar");
        expect(cssContent).toContain('background: rgba(20, 26, 36, 0.95);');
        expect(cssContent).toContain('color: var(--color-text-primary) !important;');

        // 3. Redundant controls hidden on mobile viewports (< 768px)
        expect(cssContent).toContain('.gf-sheet-top-controls {');
        expect(cssContent).toContain('.gf-floating-expand-card {');
        expect(cssContent).toContain('.gf-map-driver-pill,');
        expect(cssContent).toContain('.gf-map-users-pill,');
        expect(cssContent).toContain('.gf-map-fleet-pill {');

        // 4. Peek state does not trigger redundant floating expand card
        expect(bottomSheetContent).toContain('const isCollapsed = isManualCollapsed;');
        expect(bottomSheetContent).not.toContain('const isCollapsed = isManualCollapsed || snap === \'peek\';');
      });

      it('verifies enterprise native i18n dictionary, instant phrase translation, and DOM translation engine', async () => {
        const { t, SUPPORTED_LANGUAGES, DICTIONARY } = await import('../src/utils/i18n.ts');

        // 1. Supported languages include en, id, ko
        expect(SUPPORTED_LANGUAGES.map((l: any) => l.code)).toEqual(['en', 'id', 'ko']);

        // 2. Accurate Indonesian translations
        expect(t('Home', 'id')).toBe('Beranda');
        expect(t('Activity', 'id')).toBe('Aktivitas');
        expect(t('Inbox', 'id')).toBe('Kotak Masuk');
        expect(t('Profile', 'id')).toBe('Profil');
        expect(t('Dispatch', 'id')).toBe('Disposisi');
        expect(t('Admin', 'id')).toBe('Admin');
        expect(t('Streets', 'id')).toBe('Jalan');
        expect(t('Satellite', 'id')).toBe('Satelit');
        expect(t('Terrain', 'id')).toBe('Topografi');
        expect(t('Book a Ride', 'id')).toBe('Pesan Kendaraan');
        expect(t('Confirm Booking', 'id')).toBe('Konfirmasi Pemesanan');
        expect(t('PENDING', 'id')).toBe('Menunggu Persetujuan');
        expect(t('APPROVED', 'id')).toBe('Disetujui');
        expect(t('Full Day Reservation', 'id')).toBe('Reservasi Seharian Penuh');
        expect(t('Drop & Pick Up Later', 'id')).toBe('Antar & Jemput Nanti');
        expect(t('Sign Out', 'id')).toBe('Keluar');

        // 3. Accurate Korean translations
        expect(t('Home', 'ko')).toBe('홈');
        expect(t('Streets', 'ko')).toBe('일반지도');
        expect(t('Satellite', 'ko')).toBe('위성');
        expect(t('Terrain', 'ko')).toBe('지형');
        expect(t('Sign Out', 'ko')).toBe('로그아웃');

        // 4. English default preservation
        expect(t('Home', 'en')).toBe('Home');
        expect(t('Streets', 'en')).toBe('Streets');

        // 5. Dictionary completeness
        expect(Object.keys(DICTIONARY).length).toBeGreaterThan(50);
      });

      it('verifies cross-platform notification handler resolves ServiceWorkerRegistration and handles Illegal constructor safely', async () => {
        const { triggerSystemNotification } = await import('../src/utils/notification.ts');

        // In test / SSR / Node environment where window is undefined or Notification not granted
        const res = await triggerSystemNotification('Test Alert', { body: 'Testing cross-platform safety' });
        expect(typeof res).toBe('boolean');

        // Test with simulated Android Chrome ServiceWorkerRegistration
        const origWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

        try {
          let swNotificationShown = false;
          let swTitle = '';

          Object.defineProperty(globalThis, 'window', {
            value: {
              Notification: class MockNotification {
                constructor() {
                  throw new TypeError("Failed to construct 'Notification': Illegal constructor. Use ServiceWorkerRegistration.showNotification() instead.");
                }
                static permission = 'granted';
              },
            },
            configurable: true,
            writable: true,
          });

          Object.defineProperty(globalThis, 'navigator', {
            value: {
              serviceWorker: {
                getRegistration: async () => ({
                  showNotification: async (title: string) => {
                    swNotificationShown = true;
                    swTitle = title;
                  },
                }),
              },
            },
            configurable: true,
            writable: true,
          });

          const handled = await triggerSystemNotification('Booking Approved!', { body: 'Driver dispatched' });
          expect(handled).toBe(true);
          expect(swNotificationShown).toBe(true);
          expect(swTitle).toBe('Booking Approved!');
        } finally {
          if (origWindowDesc) {
            Object.defineProperty(globalThis, 'window', origWindowDesc);
          } else {
            delete (globalThis as any).window;
          }
          if (origNavDesc) {
            Object.defineProperty(globalThis, 'navigator', origNavDesc);
          } else {
            delete (globalThis as any).navigator;
          }
        }
      });

      it('verifies all 12 new features: 10-min reminder & 20-min auto-cancel, cancel approved booking, translation engine, sequential approval hierarchy, 413 large photo Start Trip, Online auto-ready, driver-locked petty cash reimbursement & receipt delete, driver-only schedule RBAC, nationwide POI geocoding, and 2-hour default urgent pre-booking confirmation', async () => {
        const fs = await import('fs');
        const path = await import('path');
        const { t } = await import('../src/utils/i18n.ts');

        resetDbForTesting(':memory:');
        const testApp = createApp();
        const db = getDb();

        const admRes = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const fmRes = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const hwsRes = await request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
        const drvRes = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });

        expect(admRes.status).toBe(200);
        expect(empRes.status).toBe(200);
        expect(fmRes.status).toBe(200);
        expect(hwsRes.status).toBe(200);
        expect(drvRes.status).toBe(200);

        const localAdmToken = admRes.body.token;
        const localEmpToken = empRes.body.token;
        const localFmToken = fmRes.body.token;
        const localHwsToken = hwsRes.body.token;
        const localDrvToken = drvRes.body.token;
        const empUserId = Number(empRes.body.user.id);
        const drvProfileId = Number(drvRes.body.user.driver_profile_id || 1);

        // 1. Translation engine (Item 3): dynamic patterns, parenthetical counts, multi-segment separators across EN/ID/KO
        expect(t('Booking History (3)', 'id')).toBe('Riwayat Pesanan (3)');
        expect(t('Booking History (3)', 'ko')).toBe('예약 내역 (3)');
        expect(t('Departing in 8 mins!', 'id')).toBe('Berangkat dalam 8 menit!');
        expect(t('Departing in 8 mins!', 'ko')).toBe('8분 후 출발!');
        expect(t('10 seats available', 'id')).toBe('10 kursi tersedia');
        expect(t('Stage 1/2: Awaiting Fleet PIC Consent', 'id')).toBe('Tahap 1/2: Menunggu Persetujuan PIC Fleet');
        expect(t('Stage 2/2: Fleet PIC Consented • Awaiting Head of WS', 'id')).toBe('Tahap 2/2: PIC Fleet Setuju • Menunggu Head of WS');

        // 2. Nationwide Indonesian POI Search & Reverse Geocoding (Item 11)
        const geoSearchRes = await request(testApp)
          .get('/api/geocode/search?q=Grand Indonesia')
          .set('Authorization', `Bearer ${localEmpToken}`);
        expect(geoSearchRes.status).toBe(200);
        expect(geoSearchRes.body.results.length).toBeGreaterThan(0);
        expect(geoSearchRes.body.results[0].name).toContain('Grand Indonesia');

        const geoRestoRes = await request(testApp)
          .get('/api/geocode/search?q=Sate Khas Senayan')
          .set('Authorization', `Bearer ${localEmpToken}`);
        expect(geoRestoRes.status).toBe(200);
        expect(geoRestoRes.body.results.length).toBeGreaterThan(0);

        const geoRevRes = await request(testApp)
          .get('/api/geocode/reverse?lat=-6.1950&lon=106.8224')
          .set('Authorization', `Bearer ${localEmpToken}`);
        expect(geoRevRes.status).toBe(200);
        expect(geoRevRes.body.name || geoRevRes.body.address).toBeTruthy();

        // 3. Employee can cancel an already APPROVED booking and free vehicle/driver slot (Item 2 & Item 4)
        const futureStart = new Date(Date.now() + 4 * 3600000).toISOString();
        const futureEnd = new Date(Date.now() + 5 * 3600000).toISOString();
        const createApprovedTrip = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${localEmpToken}`)
          .send({
            vehicle_id: 5,
            purpose: 'Approved Trip to Cancel',
            origin: 'Headquarters',
            destination: 'Grand Indonesia Mall, Thamrin, Jakarta Pusat',
            start_time: futureStart,
            end_time: futureEnd,
            passenger_count: 2,
          });
        expect(createApprovedTrip.status).toBe(201);
        const cancelableTripId = createApprovedTrip.body.tripId;

        // Stage 0: HWS blocked before Fleet PIC consents
        const earlyHws = await request(testApp)
          .post(`/api/trips/${cancelableTripId}/decision`)
          .set('Authorization', `Bearer ${localHwsToken}`)
          .send({ decision: 'APPROVED', reason: 'Premature HWS' });
        expect(earlyHws.status).toBe(400);

        // Stage 1: Fleet PIC consents first
        const stage1Res = await request(testApp)
          .post(`/api/trips/${cancelableTripId}/decision`)
          .set('Authorization', `Bearer ${localFmToken}`)
          .send({ decision: 'APPROVED', reason: 'Stage 1 Fleet PIC consent', driver_profile_id: 4 });
        expect(stage1Res.status).toBe(200);
        expect(stage1Res.body.status).toBe('PENDING_APPROVAL');
        expect(stage1Res.body.stage).toBe('AWAITING_HWS');

        // Stage 2: Head of WS approves second -> APPROVED
        const stage2Res = await request(testApp)
          .post(`/api/trips/${cancelableTripId}/decision`)
          .set('Authorization', `Bearer ${localHwsToken}`)
          .send({ decision: 'APPROVED', reason: 'Stage 2 HWS approval' });
        expect(stage2Res.status).toBe(200);
        expect(stage2Res.body.status).toBe('APPROVED');

        // Employee cancels the APPROVED booking
        const empCancelRes = await request(testApp)
          .post(`/api/trips/${cancelableTripId}/cancel`)
          .set('Authorization', `Bearer ${localEmpToken}`)
          .send({ reason: 'Client meeting postponed to next week' });
        expect(empCancelRes.status).toBe(200);
        expect(empCancelRes.body.status).toBe('CANCELLED');

        const cancelledBookingRow = db.prepare('SELECT status FROM bookings WHERE trip_request_id = ?').get(cancelableTripId) as any;
        expect(cancelledBookingRow.status).toBe('CANCELLED');

        // 4. 10-Min Constant Reminder, Confirm Boarding ("I Am Here"), and 20-Min No-Show Auto-Cancel (Item 1)
        const tenMinStart = new Date(Date.now() + 7 * 60000).toISOString();
        const tenMinEnd = new Date(Date.now() + 67 * 60000).toISOString();
        const remTripRes = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${localEmpToken}`)
          .send({
            vehicle_id: 5,
            purpose: 'Reminder & Boarding Test',
            origin: 'Headquarters',
            destination: 'Pacific Place Mall, SCBD, Jakarta Selatan',
            start_time: tenMinStart,
            end_time: tenMinEnd,
            passenger_count: 1,
            urgent_reason: 'Immediate client briefing',
          });
        expect(remTripRes.status).toBe(201);
        const remTripId = remTripRes.body.tripId;

        await request(testApp)
          .post(`/api/trips/${remTripId}/decision`)
          .set('Authorization', `Bearer ${localAdmToken}`)
          .send({ decision: 'APPROVED', reason: 'Admin approval for reminder test', driver_profile_id: drvProfileId });

        // Polling /api/notifications runs checkTripAlertsAndAutoCancellations -> stamps last_reminder_sent_at & sends 10-min reminder
        const notifCheckRes = await request(testApp)
          .get('/api/notifications')
          .set('Authorization', `Bearer ${localEmpToken}`);
        expect(notifCheckRes.status).toBe(200);

        const afterRemRow = db.prepare('SELECT last_reminder_sent_at, passenger_boarded_at FROM trip_requests WHERE id = ?').get(remTripId) as any;
        expect(afterRemRow.last_reminder_sent_at).toBeTruthy();
        expect(afterRemRow.passenger_boarded_at).toBeNull();

        // Employee clicks "I Am Here / Confirm Boarding"
        const boardRes = await request(testApp)
          .post(`/api/trips/${remTripId}/confirm-boarding`)
          .set('Authorization', `Bearer ${localEmpToken}`);
        expect(boardRes.status).toBe(200);
        expect(boardRes.body.passenger_boarded_at).toBeTruthy();

        // Simulate another approved trip where employee DOES NOT show up within 20 minutes after departure
        const overdueStart = new Date(Date.now() - 25 * 60000).toISOString();
        const overdueEnd = new Date(Date.now() + 35 * 60000).toISOString();
        const noShowInsert = db.prepare(`
          INSERT INTO trip_requests (requester_id, department_id, vehicle_id, purpose, origin, destination, start_time, end_time, passenger_count, status)
          VALUES (?, 1, 6, 'No Show Trip', 'HQ', 'Plaza Indonesia', ?, ?, 1, 'APPROVED')
        `).run(empUserId, overdueStart, overdueEnd);
        const noShowTripId = Number(noShowInsert.lastInsertRowid);
        db.prepare(`
          INSERT INTO bookings (trip_request_id, vehicle_id, booked_by, purpose, start_time, end_time, status)
          VALUES (?, 6, ?, 'No Show Trip', ?, ?, 'ACTIVE')
        `).run(noShowTripId, empUserId, overdueStart, overdueEnd);

        // Trigger check via /api/trips
        await request(testApp).get('/api/trips').set('Authorization', `Bearer ${localEmpToken}`);
        const noShowRow = db.prepare('SELECT status FROM trip_requests WHERE id = ?').get(noShowTripId) as any;
        expect(noShowRow.status).toBe('CANCELLED');
        const noShowBooking = db.prepare('SELECT status FROM bookings WHERE trip_request_id = ?').get(noShowTripId) as any;
        expect(noShowBooking.status).toBe('CANCELLED');

        // 5. Driver Start Trip with large base64 photo (> 600KB) succeeds without HTTP 413 (Item 5)
        const largeBase64Photo = 'data:image/jpeg;base64,/9j/' + 'A'.repeat(650000);
        const startTripRes = await request(testApp)
          .post(`/api/driver/trips/${remTripId}/start`)
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            start_odometer: 25100,
            start_odometer_photo: largeBase64Photo,
          });
        expect(startTripRes.status).toBe(200);
        expect(startTripRes.body.trip.status).toBe('IN_PROGRESS');

        // 6. Driver Schedule Authorization: Driver only sees own schedule, while Admin/FM/HWS see all (Item 10)
        const drvBookingsRes = await request(testApp)
          .get('/api/bookings')
          .set('Authorization', `Bearer ${localDrvToken}`);
        expect(drvBookingsRes.status).toBe(200);
        expect(drvBookingsRes.body.can_view_all_schedules).toBe(false);
        expect(drvBookingsRes.body.bookings.every((b: any) => Number(b.driver_profile_id) === drvProfileId)).toBe(true);

        const fmBookingsRes = await request(testApp)
          .get('/api/bookings')
          .set('Authorization', `Bearer ${localFmToken}`);
        expect(fmBookingsRes.status).toBe(200);
        expect(fmBookingsRes.body.can_view_all_schedules).toBe(true);
        expect(fmBookingsRes.body.bookings.length).toBeGreaterThanOrEqual(drvBookingsRes.body.bookings.length);

        const hwsBookingsRes = await request(testApp)
          .get('/api/bookings')
          .set('Authorization', `Bearer ${localHwsToken}`);
        expect(hwsBookingsRes.status).toBe(200);
        expect(hwsBookingsRes.body.can_view_all_schedules).toBe(true);

        // 7. Operational Funds (Rp 2.5M/week), Auto-Locked Driver Vehicle, & Receipt Photo Delete
        const beforeDriver = db.prepare('SELECT petty_cash_balance FROM driver_profiles WHERE id = ?').get(drvProfileId) as any;
        const initialOpFunds = Number(beforeDriver.petty_cash_balance ?? 2500000);
        expect(initialOpFunds).toBe(2500000);
        const otherDriverVeh = db.prepare('SELECT id FROM vehicles WHERE default_driver_id IS NOT NULL AND default_driver_id != ? LIMIT 1').get(drvProfileId) as { id: number };
        const validJpegBase64 = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

        const expCreateRes = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            vehicle_id: otherDriverVeh.id, // Even if another driver's vehicle is submitted, server auto-locks to drv_budi's assigned vehicle
            category: 'Parking',
            amount: 25000,
            description: 'Cash parking at Pacific Place Mall',
            receipt_data_url: validJpegBase64,
            receipt_filename: 'parking-receipt.jpg',
          });
        expect(expCreateRes.status).toBe(201);
        const expenseId = expCreateRes.body.expense.id;
        expect(expCreateRes.body.operational_funds_balance).toBe(initialOpFunds - 25000);

        const createdExpRow = db.prepare('SELECT vehicle_id, driver_profile_id, payment_source, receipt_data_url FROM expenses WHERE id = ?').get(expenseId) as any;
        expect(createdExpRow.driver_profile_id).toBe(drvProfileId);
        expect(createdExpRow.vehicle_id).not.toBe(otherDriverVeh.id);
        expect(createdExpRow.payment_source).toBe('OPERATIONAL_FUNDS');
        expect(createdExpRow.receipt_data_url).toBeTruthy();

        // Delete receipt photo from expense
        const delReceiptRes = await request(testApp)
          .delete(`/api/expenses/${expenseId}/receipt`)
          .set('Authorization', `Bearer ${localDrvToken}`);
        expect(delReceiptRes.status).toBe(200);
        const afterDelReceiptRow = db.prepare('SELECT receipt_data_url, receipt_document_id, receipt_filename FROM expenses WHERE id = ?').get(expenseId) as any;
        expect(afterDelReceiptRow.receipt_data_url).toBeNull();
        expect(afterDelReceiptRow.receipt_document_id).toBeNull();
        expect(afterDelReceiptRow.receipt_filename).toBeNull();

        // Approve Operational Funds Parking with FM Fare Assignment -> Real Weekly Wallet stays deducted (no auto-replenish, no Reimbursement)
        const approveExpRes = await request(testApp)
          .patch(`/api/expenses/${expenseId}`)
          .set('Authorization', `Bearer ${localFmToken}`)
          .send({ approval_status: 'APPROVED', fare_assigned_amount: 25000, reason: 'Parking fare verified by FM' });
        expect(approveExpRes.status).toBe(200);
        expect(approveExpRes.body.expense.approval_status).toBe('APPROVED');
        expect(approveExpRes.body.expense.reimbursement_status).toBe('NOT_APPLICABLE');
        expect(Number(approveExpRes.body.expense.fare_assigned_amount)).toBe(25000);

        const afterDriver = db.prepare('SELECT petty_cash_balance FROM driver_profiles WHERE id = ?').get(drvProfileId) as any;
        expect(Number(afterDriver.petty_cash_balance)).toBe(initialOpFunds - 25000);

        // 8. Verify UI source code for Items 6, 8, 11, 12
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf8');
        expect(appTsx).toContain('compressImageFileToDataUrl');
        expect(appTsx).toContain('showPreBookingConfirmModal');
        expect(appTsx).toContain('confirm-prebooking-submit-btn');
        expect(appTsx).toContain('onPinMoveAddress');
        expect(appTsx).toContain('confirm-boarding');
        expect(appTsx).toContain('driver-online-toggle-sheet-btn');
      }, 30000);
    });

    describe('11 User Bug Fixes & Operational Enhancements (Geocoding, Round Trip, 07:00-16:00 Calendar Schedule, Negotiation/Hitchhike, Auto-Accept Driver & Odometer Photo)', () => {
      it('verifies vast Greater Jakarta & Indonesia geocoding, Round Trip alias, 07:00-16:00 Schedule Calendar, Hitchhike/Cancel negotiation, Auto-Accept Driver orders, mandatory Odometer photos, Back buttons, and API URL normalization', async () => {
        const fs = await import('fs');
        const path = await import('path');
        const { searchIndonesianPois } = await import('../src/server/indonesian-pois.ts');

        resetDbForTesting(':memory:');
        const testApp = createApp();
        const db = getDb();

        const admRes = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const drvRes = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });
        expect(admRes.status).toBe(200);
        expect(empRes.status).toBe(200);
        expect(drvRes.status).toBe(200);

        const localAdmToken = admRes.body.token;
        const localEmpToken = empRes.body.token;
        const localDrvToken = drvRes.body.token;
        const drvProfileId = Number(drvRes.body.user.driver_profile_id || 1);

        // 1. Vast Greater Jakarta (Jabodetabek) & Indonesia Geocoding
        for (const query of ['Kebayoran Baru', 'Cilandak', 'Kelapa Gading', 'Bintaro', 'BSD', 'PIK 2', 'Cikarang', 'Cibubur', 'Depok', 'Bogor', 'Karawang', 'pim', 'kokas', 'ganci']) {
          const hits = searchIndonesianPois(query);
          expect(hits.length).toBeGreaterThan(0);
        }

        // 2. API URL Normalization (prevents "API Not Found" on double slashes or proxy subpaths)
        const doubleSlashHealth = await request(testApp).get('//api//health');
        expect(doubleSlashHealth.status).toBe(200);
        expect(doubleSlashHealth.body.status).toBe('ok');

        const proxyPrefixHealth = await request(testApp).get('/fleet/api/health');
        expect(proxyPrefixHealth.status).toBe(200);
        expect(proxyPrefixHealth.body.status).toBe('ok');

        // 3. Round Trip reservation mode alias (ROUND_TRIP -> DROP_AND_PICKUP) & Auto-Acknowledged Driver Assignment
        const baseStartMs = Date.now() + 36 * 3600_000;
        const startIso = new Date(baseStartMs).toISOString();
        const rpIso = new Date(baseStartMs + 2 * 3600_000).toISOString();
        const endIso = new Date(baseStartMs + 3 * 3600_000).toISOString();

        const roundTripRes = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${localEmpToken}`)
          .send({
            vehicle_id: 3,
            purpose: 'Round Trip Client Visit to BSD City',
            origin: 'PT Samsung Electronics Indonesia - Jababeka Plant',
            destination: 'BSD City & Green Office Park (GOP), Tangerang Selatan',
            start_time: startIso,
            return_pickup_time: rpIso,
            end_time: endIso,
            reservation_type: 'ROUND_TRIP',
            passengers: [{ id: 1, nickname: 'Ahmad' }, { id: 2, nickname: 'Riza' }],
            passenger_nickname: '1. Ahmad, 2. Riza',
          });
        expect(roundTripRes.status).toBe(201);
        const rtTripId = roundTripRes.body.tripId;
        expect(roundTripRes.body.trip.reservation_type).toBe('DROP_AND_PICKUP');

        // 3B. Auto-Assign Available Car & Driver (vehicle_id omitted / 'AUTO') assigns a different conflict-free car automatically
        const autoAssignRes = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${localEmpToken}`)
          .send({
            vehicle_id: 'AUTO',
            purpose: 'Auto-Assigned Standard Trip to Senayan',
            origin: 'Headquarters',
            destination: 'Plaza Senayan, Jakarta Pusat',
            start_time: startIso,
            end_time: endIso,
            reservation_type: 'STANDARD_TRIP',
            passengers: [{ id: 1, nickname: 'Budi' }],
            passenger_nickname: '1. Budi',
          });
        expect(autoAssignRes.status).toBe(201);
        expect(autoAssignRes.body.trip.vehicle_id).toBeTruthy();
        expect(Number(autoAssignRes.body.trip.vehicle_id)).not.toBe(3);

        // Verify assignment is auto-acknowledged immediately (no manual Acknowledge Order needed)
        const autoAsn = db.prepare('SELECT acknowledged_at FROM assignments WHERE trip_request_id = ? AND is_current = 1').get(rtTripId) as any;
        if (autoAsn) {
          expect(autoAsn.acknowledged_at).toBeTruthy();
        }

        // 4. Google Calendar Schedule endpoint (/api/schedule/calendar) shows active bookings with Group, PIC, Passengers, Destination, Duration
        const calRes = await request(testApp)
          .get('/api/schedule/calendar')
          .set('Authorization', `Bearer ${localEmpToken}`);
        expect(calRes.status).toBe(200);
        expect(calRes.body.can_view_all_schedules).toBe(true);
        const calTrip = calRes.body.scheduleTrips.find((t: any) => Number(t.id) === Number(rtTripId));
        expect(calTrip).toBeTruthy();
        expect(calTrip.requester_name).toBeTruthy();
        expect(calTrip.department_name).toBeTruthy();
        expect(calTrip.destination).toContain('BSD City');

        // 5. Hitchhike & Cancel Negotiation workflow
        const negotiateRes = await request(testApp)
          .post(`/api/trips/${rtTripId}/negotiate`)
          .set('Authorization', `Bearer ${localAdmToken}`)
          .send({
            action_type: 'HITCHHIKE',
            passenger_nickname: 'Sarah',
            message: 'Going to BSD City too, can I join?',
          });
        expect(negotiateRes.status).toBe(201);
        expect(negotiateRes.body.ok).toBe(true);

        const acceptHitchhikeRes = await request(testApp)
          .post(`/api/trips/${rtTripId}/hitchhike-accept`)
          .set('Authorization', `Bearer ${localEmpToken}`)
          .send({
            passenger_nickname: 'Sarah',
          });
        expect(acceptHitchhikeRes.status).toBe(200);
        expect(acceptHitchhikeRes.body.trip.passenger_nickname).toContain('Sarah');
        expect(acceptHitchhikeRes.body.trip.passenger_count).toBe(3);

        // 6. Mandatory Odometer Photo & Manual Input when enforce_photo is true on Start & Complete Trip
        await request(testApp)
          .post(`/api/trips/${rtTripId}/decision`)
          .set('Authorization', `Bearer ${localAdmToken}`)
          .send({
            decision: 'APPROVED',
            vehicle_id: 3,
            driver_profile_id: drvProfileId,
            reason: 'Approved for Round Trip test',
          });

        const failStartNoPhoto = await request(testApp)
          .post(`/api/driver/trips/${rtTripId}/start`)
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            start_odometer: 50000,
            enforce_photo: true,
          });
        expect(failStartNoPhoto.status).toBe(400);
        expect(failStartNoPhoto.body.error).toContain('Mandatory photo');

        const okStartWithPhoto = await request(testApp)
          .post(`/api/driver/trips/${rtTripId}/start`)
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            start_odometer: 50000,
            start_odometer_photo: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            enforce_photo: true,
          });
        expect(okStartWithPhoto.status).toBe(200);

        const failCompleteNoPhoto = await request(testApp)
          .post(`/api/driver/trips/${rtTripId}/complete`)
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            end_odometer: 50045,
            enforce_photo: true,
          });
        expect(failCompleteNoPhoto.status).toBe(400);
        expect(failCompleteNoPhoto.body.error).toContain('Mandatory photo');

        const okCompleteWithPhoto = await request(testApp)
          .post(`/api/driver/trips/${rtTripId}/complete`)
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            end_odometer: 50045,
            end_odometer_photo: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            enforce_photo: true,
          });
        expect(okCompleteWithPhoto.status).toBe(200);

        // 7. Once trip is COMPLETED, it remains in /api/schedule/calendar for usage audit with status COMPLETED
        const calAfterComplete = await request(testApp)
          .get('/api/schedule/calendar')
          .set('Authorization', `Bearer ${localEmpToken}`);
        expect(calAfterComplete.status).toBe(200);
        const completedCalEntry = calAfterComplete.body.scheduleTrips.find((t: any) => Number(t.id) === Number(rtTripId));
        expect(completedCalEntry).toBeTruthy();
        expect(completedCalEntry.status).toBe('COMPLETED');

        // 8. Verify UI terminology ("Chauffeur" replaced by "Driver", Back buttons present, Auto-Accepted Order present)
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf8');
        expect(appTsx.toLowerCase()).not.toContain('chauffeur');
        expect(appTsx).toContain('Auto-Accepted Order');
        expect(appTsx).not.toContain(">Acknowledge Order<");
        expect(appTsx).toContain('id="route-back-btn"');
        expect(appTsx).toContain('id="vehicle-back-btn"');
        expect(appTsx).toContain('id="summary-back-btn"');
        expect(appTsx).toContain('id="schedule-back-btn"');
        expect(appTsx).toContain('id="activity-back-btn"');
        expect(appTsx).toContain('id="inbox-back-btn"');
        expect(appTsx).toContain('id="profile-back-btn"');
      });

      it('verifies resilient trip cancel (zero API endpoint not found), compact uncropped LanguageSwitcher, no employee car selection, and Fleet Manager available-car-only assignment', async () => {
        const fs = await import('fs');
        const path = await import('path');

        resetDbForTesting(':memory:');
        const testApp = createApp();

        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const fmRes = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const admRes = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
        expect(empRes.status).toBe(200);
        expect(fmRes.status).toBe(200);
        expect(admRes.status).toBe(200);

        const empTok = empRes.body.token;
        const fmTok = fmRes.body.token;
        const admTok = admRes.body.token;

        const baseMs = Date.now() + 48 * 3600_000;
        const sIso = new Date(baseMs).toISOString();
        const eIso = new Date(baseMs + 2 * 3600_000).toISOString();

        // 1. Test cancel with trailing slash (/api/trips/:id/cancel/) and DELETE /api/trips/:id -> zero "API endpoint not found"
        const t1 = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empTok}`)
          .send({
            vehicle_id: 'AUTO',
            purpose: 'Cancel trailing slash test',
            origin: 'Headquarters',
            destination: 'SCBD, Jakarta Selatan',
            start_time: sIso,
            end_time: eIso,
            passengers: [{ id: 1, nickname: 'Alex' }],
          });
        expect(t1.status).toBe(201);

        const cancelTrailing = await request(testApp)
          .post(`/api/trips/${t1.body.tripId}/cancel/`)
          .set('Authorization', `Bearer ${empTok}`)
          .send({ reason: 'Changed schedule' });
        expect(cancelTrailing.status).toBe(200);
        expect(cancelTrailing.body.status).toBe('CANCELLED');

        const t2 = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empTok}`)
          .send({
            vehicle_id: 'AUTO',
            purpose: 'Cancel DELETE alias test',
            origin: 'Headquarters',
            destination: 'BSD City',
            start_time: sIso,
            end_time: eIso,
            passengers: [{ id: 1, nickname: 'Alex' }],
          });
        expect(t2.status).toBe(201);

        const cancelDelete = await request(testApp)
          .delete(`/api/trips/${t2.body.tripId}`)
          .set('Authorization', `Bearer ${empTok}`)
          .send({ cancellation_reason: 'Deleted by user' });
        expect(cancelDelete.status).toBe(200);
        expect(cancelDelete.body.status).toBe('CANCELLED');

        // 2. Fleet Manager can ONLY assign an available car during approval
        // Book car #1 for another trip in the same slot so car #1 is BUSY
        const busyTrip = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${admTok}`)
          .send({
            vehicle_id: 1,
            purpose: 'Blocking Car 1',
            origin: 'Headquarters',
            destination: 'Cikarang',
            start_time: sIso,
            end_time: eIso,
            passengers: [{ id: 1, nickname: 'Admin' }],
          });
        expect(busyTrip.status).toBe(201);

        // Employee submits a request without picking a car (AUTO)
        const pendingTrip = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empTok}`)
          .send({
            vehicle_id: 'AUTO',
            purpose: 'Employee trip awaiting FM car assignment',
            origin: 'Headquarters',
            destination: 'Senayan',
            start_time: sIso,
            end_time: eIso,
            passengers: [{ id: 1, nickname: 'Alex' }],
          });
        expect(pendingTrip.status).toBe(201);
        const pendingId = pendingTrip.body.tripId;

        // Availability endpoint with exclude_trip_id marks car #1 unavailable and pendingTrip's car available
        const availRes = await request(testApp)
          .get(`/api/availability?start_time=${encodeURIComponent(sIso)}&end_time=${encodeURIComponent(eIso)}&exclude_trip_id=${pendingId}`)
          .set('Authorization', `Bearer ${fmTok}`);
        expect(availRes.status).toBe(200);
        const car1Avail = availRes.body.vehicles.find((v: any) => Number(v.id) === 1);
        expect(car1Avail.isAvailable).toBe(false);
        const freeCar = availRes.body.vehicles.find((v: any) => v.status === 'Available' && v.isAvailable === true);
        expect(freeCar).toBeTruthy();

        // FM attempting to assign BUSY car #1 in Stage 1 must be blocked with 409
        const fmBusyAttempt = await request(testApp)
          .post(`/api/trips/${pendingId}/decision`)
          .set('Authorization', `Bearer ${fmTok}`)
          .send({
            decision: 'APPROVED',
            vehicle_id: 1,
            reason: 'Trying busy car',
          });
        expect(fmBusyAttempt.status).toBe(409);

        // FM assigning an AVAILABLE car succeeds cleanly
        const fmAvailAssign = await request(testApp)
          .post(`/api/trips/${pendingId}/decision`)
          .set('Authorization', `Bearer ${fmTok}`)
          .send({
            decision: 'APPROVED',
            vehicle_id: freeCar.id,
            reason: 'Assigned available car by Fleet Manager',
          });
        expect(fmAvailAssign.status).toBe(200);
        expect(Number(fmAvailAssign.body.trip.vehicle_id)).toBe(Number(freeCar.id));

        // 3. UI Verification: No employee car picker, compact LanguageSwitcher, FM available-car-only select
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf8');
        const appShellTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/AppShell.tsx'), 'utf8');
        expect(appTsx).toContain('id="fleet-manager-car-assignment-notice"');
        expect(appTsx).not.toContain('toggle-optional-vehicle-picker-btn');
        expect(appTsx).toContain('id="dispatch-available-vehicle-select"');
        expect(appShellTsx).toContain('<LanguageSwitcher compact />');
      });

      it('verifies 1-Driver-1-Fixed-Car Fleet PIC selection, 1M req/min scalable DDoS limiter, nationwide Indonesia geocoding, and Gojek-style route & destination zoom', async () => {
        const fs = await import('fs');
        const path = await import('path');
        const express = (await import('express')).default;
        const { createRateLimiter } = await import('../src/server/rate-limit.ts');

        resetDbForTesting(':memory:');
        const testApp = createApp();
        const db = getDb();

        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const fmRes = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        expect(empRes.status).toBe(200);
        expect(fmRes.status).toBe(200);
        const empTok = empRes.body.token;
        const fmTok = fmRes.body.token;

        // 1. 1 Driver = 1 Fixed Car: Selecting a driver automatically locks the trip to that driver's fixed vehicle
        const fixedVehRow = db
          .prepare('SELECT id, default_driver_id FROM vehicles WHERE default_driver_id IS NOT NULL ORDER BY id ASC LIMIT 2')
          .all() as Array<{ id: number; default_driver_id: number }>;
        expect(fixedVehRow.length).toBeGreaterThanOrEqual(2);
        const targetDriverId = fixedVehRow[1].default_driver_id;
        const targetDriverFixedCarId = fixedVehRow[1].id;
        const differentCarId = fixedVehRow[0].id;

        const baseMs = Date.now() + 72 * 3600_000;
        const sIso = new Date(baseMs).toISOString();
        const eIso = new Date(baseMs + 2 * 3600_000).toISOString();

        const tripRes = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empTok}`)
          .send({
            vehicle_id: differentCarId,
            auto_assign: true,
            purpose: 'Fixed Driver-Car Pair Test',
            origin: 'Headquarters',
            destination: 'Bandung, Jawa Barat',
            start_time: sIso,
            end_time: eIso,
            passengers: [{ id: 1, nickname: 'Alex' }],
          });
        expect(tripRes.status).toBe(201);

        // Even if an arbitrary vehicle_id is sent, enforce_fixed_driver_car locks vehicle_id to the driver's fixed car
        const fmDecision = await request(testApp)
          .post(`/api/trips/${tripRes.body.tripId}/decision`)
          .set('Authorization', `Bearer ${fmTok}`)
          .send({
            decision: 'APPROVED',
            driver_profile_id: targetDriverId,
            vehicle_id: differentCarId,
            enforce_fixed_driver_car: true,
            reason: 'Assigned driver with fixed car',
          });
        expect(fmDecision.status).toBe(200);
        expect(Number(fmDecision.body.trip.vehicle_id)).toBe(Number(targetDriverFixedCarId));

        // 2. Scalable DDoS-Only Rate Limiter: default limit is 1,000,000 req/min and respects X-Forwarded-For
        const rlApp = express();
        rlApp.use(createRateLimiter({ skipInTests: false }));
        rlApp.get('/ping', (_req, res) => res.json({ ok: true }));
        const rlRes = await request(rlApp).get('/ping').set('X-Forwarded-For', '203.0.113.42, 10.0.0.1');
        expect(rlRes.status).toBe(200);
        expect(Number(rlRes.headers['x-ratelimit-limit'])).toBeGreaterThanOrEqual(1_000_000);

        // 3. Nationwide Indonesia Geocoding (outside Greater Jakarta: Bandung, Surabaya, Bali, Yogyakarta, Medan)
        for (const city of ['Bandung', 'Surabaya', 'Denpasar', 'Yogyakarta', 'Medan']) {
          const geoRes = await request(testApp)
            .get(`/api/geocode/search?q=${encodeURIComponent(city)}`)
            .set('Authorization', `Bearer ${empTok}`);
          expect(geoRes.status).toBe(200);
          expect(geoRes.body.results.length).toBeGreaterThan(0);
        }

        // 4. Route calculation returns smooth valid geometry without error
        const routeRes = await request(testApp)
          .get('/api/route?originLat=-6.2088&originLon=106.8456&destLat=-6.9175&destLon=107.6191')
          .set('Authorization', `Bearer ${empTok}`);
        expect(routeRes.status).toBe(200);
        expect(routeRes.body.distanceKm).toBeGreaterThan(0);
        expect(routeRes.body.durationMin).toBeGreaterThan(0);
        expect(Array.isArray(routeRes.body.geometry)).toBe(true);
        expect(routeRes.body.geometry.length).toBeGreaterThanOrEqual(2);

        // 5. Verify UI source for Driver-first fixed car display, free ArcGIS/Photon client search, and Gojek map zoom
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf8');
        const mapViewTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/MapView.tsx'), 'utf8');
        expect(appTsx).toContain('id="dispatch-available-driver-select"');
        expect(appTsx).toContain('id="dispatch-fixed-vehicle-display"');
        expect(appTsx).toContain('enforce_fixed_driver_car');
        expect(appTsx).toContain('geocode.arcgis.com');
        expect(appTsx).toContain('photon.komoot.io');
        expect(appTsx).toContain('routing.openstreetmap.de');
        expect(mapViewTsx).toContain('fitGojekRouteCamera');
      }, 45000);

      it('hides other users and all drivers during booking, and unlocks assigned driver live GPS & pickup ETA only within 10 minutes before scheduled departure or IN_PROGRESS', async () => {
        const fs = await import('fs');
        const path = await import('path');

        resetDbForTesting(':memory:');
        const testApp = createApp();
        const db = getDb();

        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const fmRes = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const hwsRes = await request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
        const drvRes = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });
        expect(empRes.status).toBe(200);
        expect(fmRes.status).toBe(200);
        expect(drvRes.status).toBe(200);
        const empTok = empRes.body.token;
        const fmTok = fmRes.body.token;
        const hwsTok = hwsRes.status === 200 ? hwsRes.body.token : null;
        const drvTok = drvRes.body.token;

        // Find Budi's driver_profile_id and fixed car
        const budiRow = db
          .prepare(`SELECT dp.id as driver_profile_id, v.id as vehicle_id FROM driver_profiles dp JOIN users u ON u.id = dp.user_id JOIN vehicles v ON v.default_driver_id = dp.id WHERE u.group_username = 'drv_budi' LIMIT 1`)
          .get() as { driver_profile_id: number; vehicle_id: number };
        expect(budiRow).toBeDefined();

        // Driver reports live GPS near SCBD Jakarta
        const pingRes = await request(testApp)
          .post('/api/location/ping')
          .set('Authorization', `Bearer ${drvTok}`)
          .send({ latitude: -6.2241, longitude: 106.8099, accuracy: 8 });
        expect([200, 201]).toContain(pingRes.status);

        // Case A: Trip scheduled 2 hours from now (> 10 minutes away)
        const farStart = new Date(Date.now() + 120 * 60_000).toISOString();
        const farEnd = new Date(Date.now() + 240 * 60_000).toISOString();
        const farTripRes = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empTok}`)
          .send({
            vehicle_id: budiRow.vehicle_id,
            auto_assign: true,
            purpose: 'Future meeting 2h ahead',
            origin: 'Samsung Office Jakarta (Lobby)',
            destination: 'Plaza Indonesia',
            start_time: farStart,
            end_time: farEnd,
            passengers: [{ id: 1, nickname: 'Alex' }],
          });
        expect(farTripRes.status).toBe(201);
        const farTripId = farTripRes.body.tripId;

        // While PENDING_APPROVAL: driver live tracking must be hidden
        const pendingList = await request(testApp).get('/api/trips').set('Authorization', `Bearer ${empTok}`);
        expect(pendingList.status).toBe(200);
        const pendingTrip = pendingList.body.trips.find((t: any) => t.id === farTripId);
        expect(pendingTrip).toBeDefined();
        expect(pendingTrip.live_driver_tracking_visible).toBe(false);
        expect(pendingTrip.assigned_driver_lat).toBeNull();
        expect(pendingTrip.assigned_driver_lon).toBeNull();

        // Approve the future trip and assign Budi
        const approveFarFm = await request(testApp)
          .post(`/api/trips/${farTripId}/decision`)
          .set('Authorization', `Bearer ${fmTok}`)
          .send({
            decision: 'APPROVED',
            driver_profile_id: budiRow.driver_profile_id,
            enforce_fixed_driver_car: true,
            reason: 'Assigned Budi',
          });
        expect(approveFarFm.status).toBe(200);
        if (hwsTok && approveFarFm.body.trip?.status !== 'APPROVED') {
          const approveFarHws = await request(testApp)
            .post(`/api/trips/${farTripId}/decision`)
            .set('Authorization', `Bearer ${hwsTok}`)
            .send({ decision: 'APPROVED', reason: 'HWS approved' });
          expect(approveFarHws.status).toBe(200);
        }

        // Still > 10 minutes before start_time -> MUST still hide driver GPS & provide tracking_unlocks_at
        const approvedFarList = await request(testApp).get('/api/trips').set('Authorization', `Bearer ${empTok}`);
        const approvedFarTrip = approvedFarList.body.trips.find((t: any) => t.id === farTripId);
        expect(approvedFarTrip.status).toBe('APPROVED');
        expect(approvedFarTrip.live_driver_tracking_visible).toBe(false);
        expect(approvedFarTrip.assigned_driver_lat).toBeNull();
        expect(approvedFarTrip.assigned_driver_lon).toBeNull();
        expect(typeof approvedFarTrip.tracking_unlocks_at).toBe('string');

        // Case B: Move start_time to 5 minutes from now (inside the 10-minute pre-departure window)
        const nearStart = new Date(Date.now() + 5 * 60_000).toISOString();
        const nearEnd = new Date(Date.now() + 90 * 60_000).toISOString();
        db.prepare('UPDATE trip_requests SET start_time = ?, end_time = ? WHERE id = ?').run(nearStart, nearEnd, farTripId);

        const withinTenMinList = await request(testApp).get('/api/trips').set('Authorization', `Bearer ${empTok}`);
        const withinTenMinTrip = withinTenMinList.body.trips.find((t: any) => t.id === farTripId);
        expect(withinTenMinTrip.status).toBe('APPROVED');
        expect(withinTenMinTrip.live_driver_tracking_visible).toBe(true);
        expect(withinTenMinTrip.assigned_driver_lat).toBeCloseTo(-6.2241, 4);
        expect(withinTenMinTrip.assigned_driver_lon).toBeCloseTo(106.8099, 4);

        // Case C: IN_PROGRESS trip -> live driver GPS remains visible
        db.prepare("UPDATE trip_requests SET status = 'IN_PROGRESS' WHERE id = ?").run(farTripId);
        const inProgressList = await request(testApp).get('/api/trips').set('Authorization', `Bearer ${empTok}`);
        const inProgressTrip = inProgressList.body.trips.find((t: any) => t.id === farTripId);
        expect(inProgressTrip.live_driver_tracking_visible).toBe(true);
        expect(inProgressTrip.assigned_driver_lat).toBeCloseTo(-6.2241, 4);
        expect(inProgressTrip.assigned_driver_lon).toBeCloseTo(106.8099, 4);

        // Verify frontend enforces clean passenger map (no other users / no all-fleet cars) and gated ETA UI
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf8');
        const mapViewTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/MapView.tsx'), 'utf8');
        expect(appTsx).toContain('userPins={[]}');
        expect(appTsx).toContain('fleetPositions={undefined}');
        expect(appTsx).toContain('canShowAssignedDriverLive');
        expect(appTsx).toContain('id="live-driver-eta-card"');
        expect(appTsx).toContain('id="driver-tracking-locked-notice"');
        expect(appTsx).toContain('driverToPickupEta');
        expect(mapViewTsx).toContain('gf-assigned-driver-marker');
        expect(mapViewTsx).toContain('driverToPickupEta');
      });

      it('locks APPROVED bookings so Fleet PIC and Head of WS cannot modify or reject them (only requester can cancel), and zooms map with route & ETA upon destination selection', async () => {
        const fs = await import('fs');
        const path = await import('path');

        resetDbForTesting(':memory:');
        const testApp = createApp();

        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const fmRes = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const hwsRes = await request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
        const admRes = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });

        const empTok = empRes.body.token;
        const fmTok = fmRes.body.token;
        const hwsTok = hwsRes.body.token;
        const admTok = admRes.body.token;

        const startIso = new Date(Date.now() + 24 * 3600_000).toISOString();
        const endIso = new Date(Date.now() + 26 * 3600_000).toISOString();

        const created = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empTok}`)
          .send({
            vehicle_id: 1,
            auto_assign: true,
            purpose: 'Immutable Approval Test',
            origin: 'Head Office SCBD',
            destination: 'Menara Astra',
            start_time: startIso,
            end_time: endIso,
            passengers: [{ id: 1, nickname: 'Alex' }],
          });
        expect(created.status).toBe(201);
        const tripId = created.body.tripId;

        // Stage 1: Fleet PIC approves and assigns driver #1
        const s1 = await request(testApp)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${fmTok}`)
          .send({ decision: 'APPROVED', driver_profile_id: 1, enforce_fixed_driver_car: true });
        expect(s1.status).toBe(200);
        const stage1VehicleId = Number(s1.body.trip.vehicle_id);

        // Immediately after Fleet PIC approves Stage 1 (even before Stage 2), nobody (FM, HWS, ADM) can reject it, and FM cannot edit it!
        for (const tok of [fmTok, hwsTok, admTok]) {
          const rejectAfterPic = await request(testApp)
            .post(`/api/trips/${tripId}/decision`)
            .set('Authorization', `Bearer ${tok}`)
            .send({ decision: 'REJECTED', reason: 'Attempt to reject after Fleet PIC approved' });
          expect(rejectAfterPic.status).toBe(400);
          expect(rejectAfterPic.body.error).toMatch(/already APPROVED by Fleet PIC and locked/i);
        }

        const editByPicAfterPic = await request(testApp)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${fmTok}`)
          .send({ decision: 'APPROVED', driver_profile_id: 2 });
        expect(editByPicAfterPic.status).toBe(400);
        expect(editByPicAfterPic.body.error).toMatch(/already APPROVED by Fleet PIC and locked/i);

        // Stage 2: Head of WS approves -> even if HWS sends a different driver/vehicle in body, it stays locked to Fleet PIC's assignment
        const s2 = await request(testApp)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${hwsTok}`)
          .send({ decision: 'APPROVED', driver_profile_id: 3, vehicle_id: 5, reason: 'Final approved' });
        expect(s2.status).toBe(200);
        expect(s2.body.trip.status).toBe('APPROVED');
        expect(Number(s2.body.trip.vehicle_id)).toBe(stage1VehicleId);
        expect(Number(s2.body.trip.driver_profile_id)).toBe(1);

        // 1. After APPROVED: Fleet PIC, Head of WS, and Admin MUST NOT be able to reject or modify the booking
        for (const tok of [fmTok, hwsTok, admTok]) {
          const rejectAfterApprove = await request(testApp)
            .post(`/api/trips/${tripId}/decision`)
            .set('Authorization', `Bearer ${tok}`)
            .send({ decision: 'REJECTED', reason: 'Trying to reject after approval' });
          expect(rejectAfterApprove.status).toBe(400);
          expect(rejectAfterApprove.body.error).toMatch(/already APPROVED and locked/i);

          const modifyAfterApprove = await request(testApp)
            .post(`/api/trips/${tripId}/decision`)
            .set('Authorization', `Bearer ${tok}`)
            .send({ decision: 'APPROVED', driver_profile_id: 2 });
          expect(modifyAfterApprove.status).toBe(400);
          expect(modifyAfterApprove.body.error).toMatch(/already APPROVED and locked/i);

          // Approvers also cannot cancel the requester's booking
          const cancelByApprover = await request(testApp)
            .post(`/api/trips/${tripId}/cancel`)
            .set('Authorization', `Bearer ${tok}`)
            .send({ reason: 'Approver trying to cancel' });
          expect(cancelByApprover.status).toBe(403);
          expect(cancelByApprover.body.error).toMatch(/Only the requester/i);
        }

        // 2. Only the requester (pemesan) can cancel their approved booking
        const cancelByRequester = await request(testApp)
          .post(`/api/trips/${tripId}/cancel`)
          .set('Authorization', `Bearer ${empTok}`)
          .send({ reason: 'Pemesan membatalkan pesanan' });
        expect(cancelByRequester.status).toBe(200);
        expect(cancelByRequester.body.status).toBe('CANCELLED');

        // 3. Verify UI source for locked approved summary, Samsung Browser Dark Mobile UI parity, & instant Gojek route zoom + ETA
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf8');
        const routeFieldsTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/RouteFields.tsx'), 'utf8');
        const mapViewTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/MapView.tsx'), 'utf8');
        const indexHtml = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
        const displayModeTs = fs.readFileSync(path.resolve(__dirname, '../src/utils/displayMode.ts'), 'utf8');
        expect(appTsx).toContain('id="dispatch-locked-summary"');
        expect(appTsx).toContain('id="dispatch-stage2-locked-view"');
        expect(appTsx).toContain('onSubmitDestination');
        expect(appTsx).toContain('id="route-live-eta-banner"');
        expect(routeFieldsTsx).toContain('onSubmitDestination');
        expect(mapViewTsx).toContain('ResizeObserver');
        expect(indexHtml).toContain('data-theme="dark"');
        expect(indexHtml).toContain('data-display-mode="mobile"');
        expect(displayModeTs).toContain('data-forced-mobile-zoom');
      });

      it('supports clickable Inbox notifications, accept/reject hitchhike (adds passenger on accept), and accept/reject cancellation (cancels and transfers booking to requester)', async () => {
        resetDbForTesting(':memory:');
        const testApp = createApp();
        const alexLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'emp_alex', password: 'Emp@123' });
        const saraLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'emp_sara', password: 'Emp@123' });
        expect(alexLogin.status).toBe(200);
        expect(saraLogin.status).toBe(200);
        const alexTok = alexLogin.body.token;
        const saraTok = saraLogin.body.token;

        const vehRes = await request(testApp).get('/api/vehicles').set('Authorization', `Bearer ${alexTok}`);
        const veh = vehRes.body.vehicles[3] || vehRes.body.vehicles[0];
        const baseDay = new Date(Date.now() + 72 * 3600000);
        baseDay.setHours(9, 0, 0, 0);
        const startIso = baseDay.toISOString();
        const endIso = new Date(baseDay.getTime() + 2 * 3600000).toISOString();

        const created = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({
            vehicle_id: veh.id,
            purpose: 'Factory Inspection Karawang',
            origin: 'Samsung Research Indonesia (SRIN), Jakarta Selatan',
            destination: 'Kawasan Industri KIIC, Karawang',
            start_time: startIso,
            end_time: endIso,
            passenger_count: 1,
            passenger_nickname: 'Alex Rivera',
            passengers: [{ nickname: 'Alex Rivera' }],
          });
        expect(created.status).toBe(201);
        const tripId = created.body.tripId;

        // 1. Sara requests HITCHHIKE -> Alex rejects
        const hhReq1 = await request(testApp)
          .post(`/api/trips/${tripId}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'HITCHHIKE', passenger_nickname: 'Sara Sales', message: 'May I join to KIIC?' });
        expect(hhReq1.status).toBe(201);
        expect(hhReq1.body.negotiationId).toBeGreaterThan(0);

        // Verify notification is returned in Alex's Inbox with negotiation metadata & can be marked read
        const alexInbox1 = await request(testApp).get('/api/notifications').set('Authorization', `Bearer ${alexTok}`);
        const hhNotif1 = alexInbox1.body.notifications.find((n: any) => Number(n.negotiation_id) === Number(hhReq1.body.negotiationId));
        expect(hhNotif1).toBeTruthy();
        expect(hhNotif1.negotiation_action_type).toBe('HITCHHIKE');
        expect(hhNotif1.negotiation_status).toBe('PENDING');

        const markRead = await request(testApp)
          .post(`/api/notifications/${hhNotif1.id}/read`)
          .set('Authorization', `Bearer ${alexTok}`);
        expect(markRead.status).toBe(200);

        const rejectHh = await request(testApp)
          .post(`/api/negotiations/${hhReq1.body.negotiationId}/respond`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ decision: 'REJECT' });
        expect(rejectHh.status).toBe(200);
        expect(rejectHh.body.status).toBe('REJECTED');

        // 2. Sara requests HITCHHIKE again -> Alex accepts -> Sara added to passenger list
        const hhReq2 = await request(testApp)
          .post(`/api/trips/${tripId}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'HITCHHIKE', passenger_nickname: 'Sara Sales', message: 'Same meeting!' });
        expect(hhReq2.status).toBe(201);

        const acceptHh = await request(testApp)
          .post(`/api/negotiations/${hhReq2.body.negotiationId}/respond`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ decision: 'ACCEPT' });
        expect(acceptHh.status).toBe(200);
        expect(acceptHh.body.status).toBe('ACCEPTED');
        expect(acceptHh.body.trip.passenger_count).toBe(2);
        expect(String(acceptHh.body.trip.passengers_json)).toContain('Sara Sales');

        // 3. Sara requests REQUEST_CANCEL -> Alex rejects (booking stays active)
        const cancelReq1 = await request(testApp)
          .post(`/api/trips/${tripId}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'REQUEST_CANCEL', message: 'Urgent VIP client pickup' });
        expect(cancelReq1.status).toBe(201);

        const rejectCancel = await request(testApp)
          .post(`/api/negotiations/${cancelReq1.body.negotiationId}/respond`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ decision: 'REJECT' });
        expect(rejectCancel.status).toBe(200);
        expect(rejectCancel.body.status).toBe('REJECTED');

        // 4. Sara requests REQUEST_CANCEL with her own 2 passengers -> Alex accepts -> original cancelled AND transferred to Sara with swapped passengers & PENDING_APPROVAL
        const cancelReq2 = await request(testApp)
          .post(`/api/trips/${tripId}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({
            action_type: 'REQUEST_CANCEL',
            passengers: ['Sara Sales', 'Dina Kusuma'],
            destination: 'Bandara Soekarno-Hatta T3',
            message: 'Urgent airport transfer',
          });
        expect(cancelReq2.status).toBe(201);

        const acceptCancel = await request(testApp)
          .post(`/api/negotiations/${cancelReq2.body.negotiationId}/respond`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ decision: 'ACCEPT' });
        expect(acceptCancel.status).toBe(200);
        expect(acceptCancel.body.status).toBe('ACCEPTED');
        expect(acceptCancel.body.cancelledTrip.status).toBe('CANCELLED');
        expect(acceptCancel.body.transferredTripId).toBeGreaterThan(0);
        expect(acceptCancel.body.transferredTrip.status).toBe('PENDING_APPROVAL');
        expect(Number(acceptCancel.body.transferredTrip.requester_id)).toBe(Number(saraLogin.body.user.id));
        expect(Number(acceptCancel.body.transferredTrip.vehicle_id)).toBe(Number(veh.id));
        expect(acceptCancel.body.transferredTrip.destination).toBe('Bandara Soekarno-Hatta T3');
        expect(acceptCancel.body.transferredTrip.passenger_count).toBe(2);
        const swappedPax = JSON.parse(acceptCancel.body.transferredTrip.passengers_json);
        expect(swappedPax.map((p: any) => p.nickname)).toEqual(['Sara Sales', 'Dina Kusuma']);

        // 5. Multi-passenger hitchhike limited by car seats + 1-click idempotency (each person is a separate numbered passenger)
        const created2 = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({
            vehicle_id: veh.id,
            purpose: 'Seat Limit & Dedupe Test',
            origin: 'Samsung Research Indonesia (SRIN), Jakarta Selatan',
            destination: 'Bandara Soekarno-Hatta T3',
            start_time: new Date(baseDay.getTime() + 24 * 3600000).toISOString(),
            end_time: new Date(baseDay.getTime() + 26 * 3600000).toISOString(),
            passenger_count: 2,
            passenger_nickname: '1. Hafi, 2. Riza',
            passengers: [{ nickname: 'Hafi' }, { nickname: 'Riza' }],
          });
        expect(created2.status).toBe(201);
        const trip2Id = created2.body.tripId;
        const maxSeats = Number(veh.seats || 4);

        // Requesting more passengers than remaining seats is rejected with 400
        const tooMany = Array.from({ length: maxSeats + 1 }, (_, i) => `ExtraPax${i + 1}`);
        const overSeatRes = await request(testApp)
          .post(`/api/trips/${trip2Id}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'HITCHHIKE', passengers: tooMany });
        expect(overSeatRes.status).toBe(400);

        // Multi-passenger hitchhike within seat limit succeeds (e.g. Tito + Budi)
        const multiHh = await request(testApp)
          .post(`/api/trips/${trip2Id}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'HITCHHIKE', passengers: ['Tito', 'Budi'] });
        expect(multiHh.status).toBe(201);

        // Duplicate pending hitchhike request from same user is blocked (409)
        const dupPending = await request(testApp)
          .post(`/api/trips/${trip2Id}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'HITCHHIKE', passengers: ['Tito'] });
        expect(dupPending.status).toBe(409);

        // 1st Accept adds Tito and Budi as 2 separate individual passengers (total 4, NOT side-by-side as 1)
        const accept1 = await request(testApp)
          .post(`/api/negotiations/${multiHh.body.negotiationId}/respond`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ decision: 'ACCEPT' });
        expect(accept1.status).toBe(200);
        expect(accept1.body.trip.passenger_count).toBe(4);
        const parsedPax = JSON.parse(accept1.body.trip.passengers_json);
        expect(parsedPax.map((p: any) => p.nickname)).toEqual(['Hafi', 'Riza', 'Tito', 'Budi']);

        // 2nd & 3rd clicks on Accept are blocked (409) — Tito is NEVER added multiple times
        const accept2 = await request(testApp)
          .post(`/api/negotiations/${multiHh.body.negotiationId}/respond`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ decision: 'ACCEPT' });
        expect(accept2.status).toBe(409);

        // Legacy hitchhike-accept also blocks duplicates (409)
        const legacyDup = await request(testApp)
          .post(`/api/trips/${trip2Id}/hitchhike-accept`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ passenger_nickname: 'Tito' });
        expect(legacyDup.status).toBe(409);
      });

      it('verifies clean signature app icon assets across PWA manifest, HTML favicons, service worker, notifications, and in-app logo', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const rootDir = path.resolve(__dirname, '..');

        // 1. Verify all generated PNG/ICO icon assets exist and are non-empty
        const requiredIcons = [
          'public/icons/app-icon.png',
          'public/icons/icon-192.png',
          'public/icons/icon-512.png',
          'public/icons/icon-192-maskable.png',
          'public/icons/icon-512-maskable.png',
          'public/apple-touch-icon.png',
          'public/favicon.png',
          'public/favicon.ico',
        ];
        for (const rel of requiredIcons) {
          const full = path.join(rootDir, rel);
          expect(fs.existsSync(full), `${rel} must exist`).toBe(true);
          expect(fs.statSync(full).size, `${rel} must be non-empty`).toBeGreaterThan(500);
        }

        // 2. Manifest references new PNG icons (both any and maskable)
        const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/manifest.webmanifest'), 'utf-8'));
        expect(Array.isArray(manifest.icons)).toBe(true);
        expect(manifest.icons.some((i: any) => i.src.includes('icon-192.png') && i.purpose === 'any')).toBe(true);
        expect(manifest.icons.some((i: any) => i.src.includes('icon-512.png') && i.purpose === 'any')).toBe(true);
        expect(manifest.icons.some((i: any) => i.src.includes('icon-512-maskable.png') && i.purpose === 'maskable')).toBe(true);

        // 3. index.html, sw.js, notification.ts, and SamsungBusLogo.tsx point to the new PNG icons
        const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf-8');
        expect(indexHtml).toContain('/favicon.png?v=3');
        expect(indexHtml).toContain('/apple-touch-icon.png?v=3');
        expect(indexHtml).toContain('/manifest.webmanifest?v=3');

        const swContent = fs.readFileSync(path.join(rootDir, 'public/sw.js'), 'utf-8');
        expect(swContent).toContain('/icons/icon-192.png?v=3');

        const notifContent = fs.readFileSync(path.join(rootDir, 'src/utils/notification.ts'), 'utf-8');
        expect(notifContent).toContain('/icons/icon-192.png?v=3');

        const logoContent = fs.readFileSync(path.join(rootDir, 'src/components/SamsungBusLogo.tsx'), 'utf-8');
        expect(logoContent).toContain('/icons/app-icon.png?v=3');
      });

      it('enforces mandatory WhatsApp phone in profile/registration, supports Forgot Password request + Admin WhatsApp link, and allows ADM direct password reset with session revocation', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');

        // Frontend UI wiring checks (Zero-PID: phone inputs removed; forgot-password & admin reset modals intact)
        expect(appTsx).toContain('id="login-forgot-password-btn"');
        expect(appTsx).toContain('id="forgot-password-modal"');
        expect(appTsx).not.toContain('id="reg-contact-number"');
        expect(appTsx).not.toContain('id="profile-contact-number"');
        expect(appTsx).toContain('id="admin-password-reset-requests-card"');
        expect(appTsx).toContain('id="admin-reset-password-modal"');

        // 1. Initialize isolated test app & verify PATCH /api/user/profile requires valid phone number
        resetDbForTesting(':memory:');
        const testApp = createApp();
        const alexLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'emp_alex', password: 'Emp@123' });
        expect(alexLogin.status).toBe(200);
        const alexTok = alexLogin.body.token;
        const alexId = alexLogin.body.user.id;

        // 1. Zero-PID profile update allows empty phone and never stores/returns contact_number
        const profileUpdateRes = await request(testApp)
          .patch('/api/user/profile')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ nickname: 'Alex (Engineering)', contact_number: '081299998888' });
        expect(profileUpdateRes.status).toBe(200);
        expect(profileUpdateRes.body.user.contact_number).toBeNull();

        // 2. Register new user without any personal phone/email (Zero-PID)
        const regRes = await request(testApp)
          .post('/api/auth/register')
          .send({
            nickname: 'Nadia Recovery Test',
            department_id: 1,
            group_username: 'nadia_recovery',
            password: 'Password@123',
          });
        expect(regRes.status).toBe(201);

        // 3. Forgot Password works via username (+ optional nickname) with zero phone/WhatsApp URL
        const missingUserForgot = await request(testApp)
          .post('/api/auth/forgot-password')
          .send({ group_username: '' });
        expect(missingUserForgot.status).toBe(400);

        const okForgot = await request(testApp)
          .post('/api/auth/forgot-password')
          .send({
            group_username: 'emp_alex',
            nickname: 'Alex (Engineering)',
            notes: 'Forgot password before client visit',
          });
        expect(okForgot.status).toBe(201);
        expect(okForgot.body.ok).toBe(true);
        expect(okForgot.body.requestId).toBeGreaterThan(0);
        expect(okForgot.body.admin_whatsapp_url).toBeFalsy();

        // 4. Non-ADM cannot view queue or reset passwords (403)
        const empQueueRes = await request(testApp)
          .get('/api/admin/password-reset-requests')
          .set('Authorization', `Bearer ${alexTok}`);
        expect(empQueueRes.status).toBe(403);

        const empResetAttempt = await request(testApp)
          .post(`/api/admin/users/${alexId}/reset-password`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ new_password: 'Hacked@123' });
        expect(empResetAttempt.status).toBe(403);

        // 5. ADM sees emp_alex's pending request and directly resets password (Zero-PID: no whatsapp_url)
        const admLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'admin', password: 'Admin@123' });
        expect(admLogin.status).toBe(200);
        const admTok = admLogin.body.token;

        const queueRes = await request(testApp)
          .get('/api/admin/password-reset-requests')
          .set('Authorization', `Bearer ${admTok}`);
        expect(queueRes.status).toBe(200);
        const alexReq = (queueRes.body.requests || []).find((r: any) => r.group_username === 'emp_alex' && r.status === 'PENDING');
        expect(alexReq).toBeTruthy();

        const resetRes = await request(testApp)
          .post(`/api/admin/users/${alexId}/reset-password`)
          .set('Authorization', `Bearer ${admTok}`)
          .send({ new_password: 'TempPass@2026' });
        expect(resetRes.status).toBe(200);
        expect(resetRes.body.ok).toBe(true);
        expect(resetRes.body.temporary_password).toBe('TempPass@2026');
        expect(resetRes.body.whatsapp_url).toBeNull();
        expect(resetRes.body.user.contact_number).toBeNull();

        // 6. Old session token is revoked (401), old password fails (401), new temporary password works (200)
        const revokedSession = await request(testApp)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${alexTok}`);
        expect(revokedSession.status).toBe(401);

        const oldPwdLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'emp_alex', password: 'Emp@123' });
        expect(oldPwdLogin.status).toBe(401);

        const newPwdLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'emp_alex', password: 'TempPass@2026' });
        expect(newPwdLogin.status).toBe(200);

        // 7. Pending reset request is now COMPLETED
        const queueAfter = await request(testApp)
          .get('/api/admin/password-reset-requests')
          .set('Authorization', `Bearer ${admTok}`);
        const resolvedReq = (queueAfter.body.requests || []).find((r: any) => Number(r.id) === Number(alexReq.id));
        expect(resolvedReq?.status).toBe('COMPLETED');
      });

      it('renders Driver Schedule across a full 24-hour window (00:00 to 24:00) including early-morning and late-night trips', async () => {
        const {
          SCHEDULE_START_HOUR,
          SCHEDULE_END_HOUR,
          getDayScheduleEvents,
        } = await import('../src/components/DriverScheduleCalendar.tsx');

        expect(SCHEDULE_START_HOUR).toBe(0);
        expect(SCHEDULE_END_HOUR).toBe(24);

        const dateStr = '2026-11-28';
        const mkLocalIso = (h: number, m = 0) => new Date(2026, 10, 28, h, m, 0, 0).toISOString();
        const sampleTrips = [
          {
            id: 901,
            vehicle_id: 1,
            status: 'APPROVED',
            start_time: mkLocalIso(1, 30),
            end_time: mkLocalIso(3, 30),
            requester_name: 'Night Shift Airport',
          },
          {
            id: 902,
            vehicle_id: 1,
            status: 'APPROVED',
            start_time: mkLocalIso(10, 0),
            end_time: mkLocalIso(12, 0),
            requester_name: 'Daytime Visit',
          },
          {
            id: 903,
            vehicle_id: 1,
            status: 'PENDING_APPROVAL',
            start_time: mkLocalIso(21, 0),
            end_time: mkLocalIso(23, 30),
            requester_name: 'Late Evening Drop',
          },
        ];

        const events = getDayScheduleEvents(sampleTrips, dateStr);
        expect(events).toHaveLength(3);
        expect(events.map((e) => e.trip.id)).toEqual([901, 902, 903]);
        expect(events[0].startH).toBeCloseTo(1.5, 2);
        expect(events[0].endH).toBeCloseTo(3.5, 2);
        expect(events[2].startH).toBeCloseTo(21, 2);
        expect(events[2].endH).toBeCloseTo(23.5, 2);
      });

      it('prevents Admins (ADM/FM/HWS) from entering Driver View or seeing Driver Dispatch shortcuts', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');

        // 1. Driver View & map rendering strictly require user.role === 'DRV'
        expect(appTsx).toContain("if (navSection === 'DRIVER' && user.role === 'DRV')");
        expect(appTsx).toContain("const showBookingMap = isCarBookingMapStep || (user.role === 'DRV' && navSection === 'DRIVER' && driverSectionTab === 'DISPATCH');");

        // 2. AppShell Driver tab and Home/Profile Driver Dispatch shortcuts are DRV-only (never isPrivileged)
        expect(appTsx).toContain("isDriverOrPrivileged={user.role === 'DRV'}");
        expect(appTsx).not.toContain('isDriverOrPrivileged={user.role === \'DRV\' || Boolean(isPrivileged)}');
        expect(appTsx).not.toContain('{(user.role === "DRV" || isPrivileged) ? (');
        expect(appTsx).not.toContain("{(user.role === 'DRV' || isPrivileged) && (");
      });

      it('transfers car timeslot on Cancel Negotiation accept with different or same location and requires fresh Fleet Manager (FM) & Head of WS (HWS) approval', async () => {
        resetDbForTesting(':memory:');
        const testApp = createApp();

        // Login Alex (first booking holder), Sara (new requester), FM, and HWS
        const [alexLogin, saraLogin, fmLogin, hwsLogin] = await Promise.all([
          request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' }),
          request(testApp).post('/api/auth/login').send({ group_username: 'emp_sara', password: 'Emp@123' }),
          request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' }),
          request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' }),
        ]);
        expect(alexLogin.status).toBe(200);
        expect(saraLogin.status).toBe(200);
        expect(fmLogin.status).toBe(200);
        expect(hwsLogin.status).toBe(200);

        const alexTok = alexLogin.body.token;
        const saraTok = saraLogin.body.token;
        const fmTok = fmLogin.body.token;
        const hwsTok = hwsLogin.body.token;

        const vehRes = await request(testApp).get('/api/vehicles').set('Authorization', `Bearer ${alexTok}`);
        const veh = vehRes.body.vehicles[0];
        const baseDay = new Date(Date.now() + 96 * 3600000);
        baseDay.setHours(10, 0, 0, 0);
        const startIso = baseDay.toISOString();
        const endIso = new Date(baseDay.getTime() + 2 * 3600000).toISOString();

        // 1. Alex books a car and gets FULL 2-stage approval (FM + HWS)
        const created = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({
            vehicle_id: veh.id,
            purpose: 'Original Alex Visit',
            origin: 'Samsung Research Indonesia (SRIN)',
            destination: 'Plant 1 Sunter',
            start_time: startIso,
            end_time: endIso,
            passenger_count: 1,
            passenger_nickname: 'Alex Engineering',
          });
        expect(created.status).toBe(201);
        const origTripId = created.body.tripId;

        const fmApproveOrig = await request(testApp)
          .post(`/api/trips/${origTripId}/decision`)
          .set('Authorization', `Bearer ${fmTok}`)
          .send({ decision: 'APPROVED', reason: 'FM Stage 1 OK' });
        expect(fmApproveOrig.status).toBe(200);

        const hwsApproveOrig = await request(testApp)
          .post(`/api/trips/${origTripId}/decision`)
          .set('Authorization', `Bearer ${hwsTok}`)
          .send({ decision: 'APPROVED', reason: 'HWS Stage 2 OK' });
        expect(hwsApproveOrig.status).toBe(200);
        expect(hwsApproveOrig.body.trip.status).toBe('APPROVED');

        // 2. Sara negotiates to cancel & transfer the car timeslot with a DIFFERENT pickup & destination
        const negRes = await request(testApp)
          .post(`/api/trips/${origTripId}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({
            action_type: 'REQUEST_CANCEL',
            origin: 'SCBD Head Office, District 8',
            destination: 'Bandara Soekarno-Hatta T3',
            purpose: 'Urgent VIP Airport Pickup',
            passengers: ['Sara Sales', 'Budi Guest'],
            message: 'Urgent VIP pickup, can we swap slots?',
          });
        expect(negRes.status).toBe(201);
        expect(negRes.body.origin).toBe('SCBD Head Office, District 8');
        expect(negRes.body.destination).toBe('Bandara Soekarno-Hatta T3');
        const negId = negRes.body.negotiationId;

        // 3. Alex sees the transfer request in Inbox with new origin & destination
        const alexInbox = await request(testApp).get('/api/notifications').set('Authorization', `Bearer ${alexTok}`);
        const negNotif = (alexInbox.body.notifications || []).find((n: any) => Number(n.negotiation_id) === Number(negId));
        expect(negNotif).toBeTruthy();
        expect(negNotif.negotiation_action_type).toBe('REQUEST_CANCEL');
        expect(negNotif.negotiation_status).toBe('PENDING');
        expect(negNotif.negotiation_origin).toBe('SCBD Head Office, District 8');
        expect(negNotif.negotiation_destination).toBe('Bandara Soekarno-Hatta T3');

        // 4. Alex accepts in Inbox -> original booking CANCELLED, slot transferred to Sara with DIFFERENT location & status PENDING_APPROVAL
        const acceptRes = await request(testApp)
          .post(`/api/negotiations/${negId}/respond`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ decision: 'ACCEPT' });
        expect(acceptRes.status).toBe(200);
        expect(acceptRes.body.cancelledTrip.status).toBe('CANCELLED');
        expect(acceptRes.body.requiresApproval).toBe(true);

        const transferred = acceptRes.body.transferredTrip;
        expect(transferred.requester_id).toBe(saraLogin.body.user.id);
        expect(transferred.vehicle_id).toBe(veh.id);
        expect(transferred.start_time).toBe(startIso);
        expect(transferred.end_time).toBe(endIso);
        expect(transferred.origin).toBe('SCBD Head Office, District 8');
        expect(transferred.destination).toBe('Bandara Soekarno-Hatta T3');
        expect(transferred.purpose).toBe('Urgent VIP Airport Pickup');
        expect(transferred.status).toBe('PENDING_APPROVAL');
        expect(transferred.passenger_count).toBe(2);

        // 5. Transferred booking MUST require fresh approval from FM (Stage 1) and HWS (Stage 2)
        // HWS cannot bypass FM
        const hwsEarly = await request(testApp)
          .post(`/api/trips/${transferred.id}/decision`)
          .set('Authorization', `Bearer ${hwsTok}`)
          .send({ decision: 'APPROVED', reason: 'Trying early HWS' });
        expect(hwsEarly.status).toBe(400);

        // FM Stage 1 consent -> still PENDING_APPROVAL (awaiting HWS)
        const fmStage1 = await request(testApp)
          .post(`/api/trips/${transferred.id}/decision`)
          .set('Authorization', `Bearer ${fmTok}`)
          .send({ decision: 'APPROVED', reason: 'FM approved transferred slot' });
        expect(fmStage1.status).toBe(200);
        expect(fmStage1.body.trip.status).toBe('PENDING_APPROVAL');

        // HWS Stage 2 final approval -> now APPROVED
        const hwsStage2 = await request(testApp)
          .post(`/api/trips/${transferred.id}/decision`)
          .set('Authorization', `Bearer ${hwsTok}`)
          .send({ decision: 'APPROVED', reason: 'HWS approved transferred slot' });
        expect(hwsStage2.status).toBe(200);
        expect(hwsStage2.body.trip.status).toBe('APPROVED');
      });

      it('keeps UI clean and professional with zero cartoon emojis in frontend components and server notifications', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const rootDir = path.resolve(__dirname, '..');
        const cartoonEmojiRe = /[\u{1F300}-\u{1FAFF}\u2600-\u26FF\u23E9-\u23FA\u2B50\u2B55\u231A\u231B]/u;

        for (const rel of ['src/App.tsx', 'src/components/MapView.tsx', 'src/server/app.ts']) {
          const content = fs.readFileSync(path.join(rootDir, rel), 'utf-8');
          expect(cartoonEmojiRe.test(content), `${rel} should not contain cartoon emojis`).toBe(false);
        }

        // Verify Different Location booking route chooser & in-notification transfer approval controls exist
        const appTsx = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf-8');
        expect(appTsx).toContain('id="negotiate-route-chooser"');
        expect(appTsx).toContain('id="btn-neg-current-location"');
        expect(appTsx).toContain('id="negotiate-geo-results"');
        expect(appTsx).toContain('id="notification-transfer-approval-box"');
        expect(appTsx).toContain('id="modal-accept-negotiation-btn"');
        expect(appTsx).toContain('id="modal-reject-negotiation-btn"');
      });

      it('auto-hydrates legacy unlinked Cancel Request notifications so users can always approve or reject inside the notification', async () => {
        resetDbForTesting(':memory:');
        const testApp = createApp();
        const db = getDb();

        const alexLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const saraLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_sara', password: 'Emp@123' });
        const alexTok = alexLogin.body.token;
        const alexId = Number(alexLogin.body.user.id);
        const saraId = Number(saraLogin.body.user.id);
        const saraNick = String(saraLogin.body.user.nickname);

        const vehiclesRes = await request(testApp).get('/api/vehicles').set('Authorization', `Bearer ${alexTok}`);
        const veh = vehiclesRes.body.vehicles[0];
        const tomorrow = new Date(Date.now() + 30 * 60 * 60 * 1000);
        const start1 = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 9, 0, 0).toISOString();
        const end1 = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 11, 0, 0).toISOString();

        // 1. Alex creates a booking
        const create1 = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({
            vehicle_id: veh.id,
            purpose: 'Original Client Meeting',
            origin: 'Samsung Cikarang Factory',
            destination: 'Bandara Internasional Soekarno-Hatta (CGK) - Terminal 3',
            start_time: start1,
            end_time: end1,
            passenger_count: 1,
            passenger_nickname: 'Alex',
          });
        expect(create1.status).toBe(201);
        const trip1Id = Number(create1.body.trip.id);

        // 2. Simulate an OLD legacy Cancel Request notification already sitting in DB with NO negotiation_requests row
        const legacyIns1 = db
          .prepare(
            `INSERT INTO notifications (user_id, trigger_type, title, body, related_entity_type, related_entity_id, delivery_status, is_read)
             VALUES (?, 'NEGOTIATE_CANCEL_REQUEST', ?, ?, 'TRIP_REQUEST', ?, 'SENT', 0)`
          )
          .run(
            alexId,
            `Schedule Negotiation (Cancel Request): ${saraNick} (People G)`,
            `${saraNick} (People G) is requesting to negotiate your booking on ${veh.registration_plate} (${veh.make} ${veh.model}, 09:00 AM - 11:00 AM) to "Bandara Internasional Soekarno-Hatta (CGK) - Terminal 3". Reason / Message: "Lebih urgent, bantu cancel tukeran slot mobil"`,
            trip1Id
          );
        const legacyNotif1Id = Number(legacyIns1.lastInsertRowid);

        // Confirm zero rows exist in negotiation_requests before GET /api/notifications
        const preCount = db.prepare('SELECT COUNT(*) as c FROM negotiation_requests').get() as { c: number };
        expect(preCount.c).toBe(0);

        // 3. Alex fetches Inbox -> backend auto-hydrates a real PENDING negotiation_id with transfer details!
        const inboxRes = await request(testApp).get('/api/notifications').set('Authorization', `Bearer ${alexTok}`);
        expect(inboxRes.status).toBe(200);
        const hydrated = (inboxRes.body.notifications || []).find((n: any) => Number(n.id) === legacyNotif1Id);
        expect(hydrated).toBeTruthy();
        expect(hydrated.negotiation_id).toBeGreaterThan(0);
        expect(hydrated.negotiation_action_type).toBe('REQUEST_CANCEL');
        expect(hydrated.negotiation_status).toBe('PENDING');
        expect(hydrated.negotiation_requester_id).toBe(saraId);
        expect(hydrated.negotiation_message).toContain('tukeran slot mobil');
        expect(hydrated.negotiation_vehicle_plate).toBe(veh.registration_plate);

        // 4. Alex approves the hydrated legacy request -> original trip cancelled & transferred to Sara as PENDING_APPROVAL
        const approveLegacyRes = await request(testApp)
          .post(`/api/negotiations/${hydrated.negotiation_id}/respond`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ decision: 'ACCEPT' });
        expect(approveLegacyRes.status).toBe(200);
        expect(approveLegacyRes.body.cancelledTrip.status).toBe('CANCELLED');
        expect(approveLegacyRes.body.transferredTrip.requester_id).toBe(saraId);
        expect(approveLegacyRes.body.transferredTrip.status).toBe('PENDING_APPROVAL');

        // 5. Also verify direct fallback POST /api/notifications/:id/respond-negotiation (without GET /api/notifications first)
        const start2 = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 13, 0, 0).toISOString();
        const end2 = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 15, 0, 0).toISOString();
        const create2 = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({
            vehicle_id: veh.id,
            purpose: 'Afternoon Site Visit',
            origin: 'Samsung Cikarang Factory',
            destination: 'SCBD Jakarta',
            start_time: start2,
            end_time: end2,
            passenger_count: 1,
            passenger_nickname: 'Alex',
          });
        expect(create2.status).toBe(201);
        const trip2Id = Number(create2.body.trip.id);

        const legacyIns2 = db
          .prepare(
            `INSERT INTO notifications (user_id, trigger_type, title, body, related_entity_type, related_entity_id, delivery_status, is_read)
             VALUES (?, 'NEGOTIATE_CANCEL_REQUEST', ?, ?, 'TRIP_REQUEST', ?, 'SENT', 0)`
          )
          .run(
            alexId,
            `Schedule Negotiation (Cancel Request): ${saraNick} (SMD G)`,
            `${saraNick} (SMD G) is requesting to negotiate your booking on ${veh.registration_plate}. Reason / Message: "Need slot urgently"`,
            trip2Id
          );
        const legacyNotif2Id = Number(legacyIns2.lastInsertRowid);

        const directFallbackRes = await request(testApp)
          .post(`/api/notifications/${legacyNotif2Id}/respond-negotiation`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ decision: 'REJECT' });
        expect(directFallbackRes.status).toBe(200);
        expect(directFallbackRes.body.status).toBe('REJECTED');

        // Verify original trip #2 stayed active when rejected
        const trip2Row = db.prepare('SELECT status FROM trip_requests WHERE id = ?').get(trip2Id) as { status: string };
        expect(trip2Row.status).toBe('PENDING_APPROVAL');
      });

      it('synchronizes cross-worker SQL.js disk writes, enforces no-store headers on all fleet APIs, and renders Gojek-style top-down Stargazer & Ioniq 5 map car icons without circles', async () => {
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const { createDatabaseEngine, ensureSqlEngineLoaded } = await import('../src/server/sqlite-compat.ts');
        const { computeMapBearingDegrees, getTopDownMapCarSvg } = await import('../src/components/CarAvatarArt.ts');

        // 1. Multi-worker SQL.js sync: Worker B immediately sees commits written by Worker A
        const prevForce = process.env.FORCE_SQLJS;
        process.env.FORCE_SQLJS = '1';
        const tmpDb = path.join(os.tmpdir(), `gf-multiworker-${Date.now()}.db`);
        try {
          await ensureSqlEngineLoaded();
          const workerA = createDatabaseEngine(tmpDb);
          workerA.exec('CREATE TABLE IF NOT EXISTS sync_probe (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL);');
          workerA.prepare('INSERT INTO sync_probe (label) VALUES (?)').run('initial-slot');

          const workerB = createDatabaseEngine(tmpDb);
          expect((workerB.prepare('SELECT COUNT(*) as c FROM sync_probe').get() as any).c).toBe(1);

          // Worker A inserts a new booking row -> persists to disk
          workerA.prepare('INSERT INTO sync_probe (label) VALUES (?)').run('device-a-new-booking');

          // Worker B reads WITHOUT restarting -> must automatically reload from disk and see 2 rows!
          const countOnB = (workerB.prepare('SELECT COUNT(*) as c FROM sync_probe').get() as any).c;
          expect(countOnB).toBe(2);

          workerA.close();
          workerB.close();
        } finally {
          if (prevForce === undefined) delete process.env.FORCE_SQLJS;
          else process.env.FORCE_SQLJS = prevForce;
          if (fs.existsSync(tmpDb)) fs.rmSync(tmpDb, { force: true });
        }

        // 2. Global Cache-Control: no-store on vehicles, trips, bookings, and schedule calendar
        resetDbForTesting(':memory:');
        const testApp = createApp();
        const alexLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const tok = alexLogin.body.token;
        for (const ep of ['/api/vehicles', '/api/trips', '/api/bookings', '/api/schedule/calendar']) {
          const r = await request(testApp).get(ep).set('Authorization', `Bearer ${tok}`);
          expect(r.status).toBe(200);
          expect(String(r.headers['cache-control'] || '')).toContain('no-store');
        }

        // 3. Gojek-style top-down Stargazer & Ioniq 5 car SVGs (no surrounding circle, road-proportional, compass bearing rotation)
        const ioniqSvg = getTopDownMapCarSvg('Hyundai Ioniq 5', 'Electric', 90);
        const stargazerSvg = getTopDownMapCarSvg('Hyundai Stargazer', 'Gasoline', 135);
        expect(ioniqSvg).toContain('data-car-model="ioniq5"');
        expect(ioniqSvg).toContain('rotate(90deg)');
        expect(ioniqSvg).not.toContain('border-radius:50%');
        expect(stargazerSvg).toContain('data-car-model="stargazer"');
        expect(stargazerSvg).toContain('rotate(135deg)');
        expect(stargazerSvg).not.toContain('border-radius:50%');

        const eastBearing = computeMapBearingDegrees(-6.2, 106.8, -6.2, 106.9);
        expect(eastBearing).toBeGreaterThan(85);
        expect(eastBearing).toBeLessThan(95);

        // Ensure MapView.tsx uses top-down car markers without circled 50px/52px car containers
        const mapViewSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/MapView.tsx'), 'utf-8');
        expect(mapViewSrc).toContain('getTopDownMapCarSvg');
        expect(mapViewSrc).not.toContain('width:50px;height:50px;border-radius:50%');
        expect(mapViewSrc).not.toContain('width:52px;height:52px;border-radius:50%');
      });

      it('supports all hitchhike/cancel negotiate route aliases, shows Account A bookings when Account B logs in, and translates notifications & transfer/hitchhike UI into ID and KO', async () => {
        resetDbForTesting(':memory:');
        const testApp = createApp();
        const { t: translateUi, translateNotificationText } = await import('../src/utils/i18n.ts');

        const alexLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const saraLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_sara', password: 'Emp@123' });
        const alexTok = alexLogin.body.token;
        const saraTok = saraLogin.body.token;

        const vehiclesRes = await request(testApp).get('/api/vehicles').set('Authorization', `Bearer ${alexTok}`);
        const veh1 = vehiclesRes.body.vehicles[0];
        const veh2 = vehiclesRes.body.vehicles[1];
        const tomorrow = new Date(Date.now() + 30 * 60 * 60 * 1000);
        const start1 = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 9, 0, 0).toISOString();
        const end1 = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 11, 0, 0).toISOString();

        // 1. Account A (Alex) creates a booking
        const create1 = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({
            vehicle_id: veh1.id,
            purpose: 'Factory Inspection',
            origin: 'Samsung Cikarang Factory',
            destination: 'SCBD Jakarta',
            start_time: start1,
            end_time: end1,
            passenger_count: 1,
            passenger_nickname: 'Alex',
          });
        expect(create1.status).toBe(201);
        const trip1Id = Number(create1.body.trip.id);

        // 2. Account B (Sara) logs in -> sees Account A's booking in BOTH /api/schedule/calendar AND /api/bookings
        const saraCal = await request(testApp).get('/api/schedule/calendar').set('Authorization', `Bearer ${saraTok}`);
        expect(saraCal.status).toBe(200);
        expect((saraCal.body.scheduleTrips || []).some((tr: any) => Number(tr.id) === trip1Id)).toBe(true);

        const saraBookings = await request(testApp).get('/api/bookings').set('Authorization', `Bearer ${saraTok}`);
        expect(saraBookings.status).toBe(200);
        const matchedBooking = (saraBookings.body.bookings || []).find((b: any) => Number(b.trip_request_id) === trip1Id);
        expect(matchedBooking).toBeTruthy();
        expect(matchedBooking.trip_status).toBe('PENDING_APPROVAL');

        // 3. Test ALL negotiate route aliases (zero 404s!)
        const negPrimary = await request(testApp)
          .post(`/api/trips/${trip1Id}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'HITCHHIKE', passengers: ['Sara'], message: 'May I join?' });
        expect(negPrimary.status).toBe(201);

        const negAliasBody = await request(testApp)
          .post('/api/trips/negotiate')
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ trip_id: trip1Id, action_type: 'REQUEST_CANCEL', origin: 'SCBD', destination: 'CGK T3', message: 'Need swap' });
        expect(negAliasBody.status).toBe(201);

        // Create a 2nd booking to verify /api/bookings/:id/negotiate and /api/negotiations aliases
        const create2 = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({
            vehicle_id: veh2.id,
            purpose: 'Vendor Visit',
            origin: 'Cikarang',
            destination: 'Karawang',
            start_time: start1,
            end_time: end1,
            passenger_count: 1,
            passenger_nickname: 'Alex',
          });
        expect(create2.status).toBe(201);
        const trip2Id = Number(create2.body.trip.id);
        const bk2 = (await request(testApp).get('/api/bookings').set('Authorization', `Bearer ${saraTok}`)).body.bookings.find(
          (b: any) => Number(b.trip_request_id) === trip2Id
        );
        expect(bk2).toBeTruthy();

        const negBookingAlias = await request(testApp)
          .post(`/api/bookings/${bk2.id}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'HITCHHIKE', passengers: ['Sara'] });
        expect(negBookingAlias.status).toBe(201);

        const negRootAlias = await request(testApp)
          .post('/api/negotiations')
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ trip_id: trip2Id, action_type: 'REQUEST_CANCEL', origin: 'Cikarang', destination: 'Bekasi' });
        expect(negRootAlias.status).toBe(201);

        // 4. Verify full EN / ID / KO translations for Notifications & Transfer / Hitchhike UI
        expect(translateUi('Car Slot Transfer Approval', 'id')).toBe('Persetujuan Pengalihan Slot Mobil');
        expect(translateUi('Car Slot Transfer Approval', 'ko')).toBe('차량 슬롯 양도 승인');
        expect(translateUi('Send Hitchhike Request', 'id')).toBe('Kirim Permintaan Nebeng');
        expect(translateUi('Send Hitchhike Request', 'ko')).toBe('합승 요청 보내기');
        expect(translateUi('Send Cancel Negotiation', 'id')).toBe('Kirim Permintaan Tukar/Batal Slot');
        expect(translateUi('Send Cancel Negotiation', 'ko')).toBe('취소/양도 요청 보내기');

        const titleSample = 'Schedule Negotiation (Cancel & Transfer): Tito (People G)';
        expect(translateNotificationText(titleSample, 'id')).toContain('Negosiasi Jadwal (Batal & Alihkan Slot): Tito (People G)');
        expect(translateNotificationText(titleSample, 'ko')).toContain('일정 협의 (취소 및 슬롯 양도): Tito (People G)');

        const bodySample = 'Tito (People G) is requesting to transfer your booking slot on B 1904 DOI.\nNew Route (Different Location): Cikarang → CGK T3.';
        expect(translateNotificationText(bodySample, 'id')).toContain('meminta pengalihan slot booking Anda pada B 1904 DOI');
        expect(translateNotificationText(bodySample, 'id')).toContain('Rute Baru (Lokasi Berbeda):');
        expect(translateNotificationText(bodySample, 'ko')).toContain('새 경로 (다른 위치):');
      });

      it('allows Admin to edit vehicle seat capacity and enforces the car seat limit on booking, hitchhike, and cancel/transfer', async () => {
        const testApp = createApp();
        const admLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'admin', password: 'Admin@123' });
        expect(admLogin.status).toBe(200);
        const admTok = admLogin.body.token;

        const alexLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'emp_alex', password: 'Emp@123' });
        const saraLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'emp_sara', password: 'Emp@123' });
        const alexTok = alexLogin.body.token;
        const saraTok = saraLogin.body.token;

        // Pick a 7-seat vehicle and reduce its capacity to 4 seats via Admin Edit Vehicle
        const vehList = await request(testApp).get('/api/vehicles').set('Authorization', `Bearer ${admTok}`);
        const mpv = vehList.body.vehicles.find((v: any) => Number(v.seats) === 7);
        expect(mpv).toBeTruthy();

        // Invalid seat count rejected
        const badSeats = await request(testApp)
          .patch(`/api/vehicles/${mpv.id}`)
          .set('Authorization', `Bearer ${admTok}`)
          .send({ seats: 0 });
        expect(badSeats.status).toBe(400);

        // Admin reduces seat capacity to 4
        const reduceRes = await request(testApp)
          .patch(`/api/vehicles/${mpv.id}`)
          .set('Authorization', `Bearer ${admTok}`)
          .send({ seats: 4 });
        expect(reduceRes.status).toBe(200);
        expect(Number(reduceRes.body.vehicle.seats)).toBe(4);

        const start = new Date(Date.now() + 9 * 3600_000).toISOString();
        const end = new Date(Date.now() + 10 * 3600_000).toISOString();

        // Booking with 5 passengers on a 4-seat car is rejected
        const overBook = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({
            vehicle_id: mpv.id,
            purpose: 'Overcapacity Check',
            origin: 'HQ',
            destination: 'Plant 1',
            start_time: start,
            end_time: end,
            passenger_count: 5,
            passengers: [{ nickname: 'A' }, { nickname: 'B' }, { nickname: 'C' }, { nickname: 'D' }, { nickname: 'E' }],
          });
        expect(overBook.status).toBe(400);

        // Booking with 2 passengers succeeds
        const validBook = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({
            vehicle_id: mpv.id,
            purpose: 'Valid 2-Pax Booking',
            origin: 'HQ',
            destination: 'Plant 1',
            start_time: start,
            end_time: end,
            passenger_count: 2,
            passengers: [{ nickname: 'Alex' }, { nickname: 'Dina' }],
          });
        expect(validBook.status).toBe(201);
        const tripId = Number(validBook.body.trip.id);

        // Hitchhike with 3 passengers (2+3 = 5 > 4) is rejected
        const overHitch = await request(testApp)
          .post(`/api/trips/${tripId}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'HITCHHIKE', passengers: ['Sara', 'Tito', 'Riza'] });
        expect(overHitch.status).toBe(400);

        // Cancel/Transfer with 5 passengers (> 4 seats) is rejected
        const overTransfer = await request(testApp)
          .post(`/api/trips/${tripId}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({
            action_type: 'REQUEST_CANCEL',
            passengers: ['Sara', 'Tito', 'Riza', 'Joshua', 'Budi'],
            origin: 'HQ',
            destination: 'CGK',
          });
        expect(overTransfer.status).toBe(400);

        // Cancel/Transfer with 4 passengers (== 4 seats) succeeds
        const okTransfer = await request(testApp)
          .post(`/api/trips/${tripId}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({
            action_type: 'REQUEST_CANCEL',
            passengers: ['Sara', 'Tito', 'Riza', 'Joshua'],
            origin: 'HQ',
            destination: 'CGK',
          });
        expect(okTransfer.status).toBe(201);

        // Admin increases seat capacity back to 5
        const incRes = await request(testApp)
          .patch(`/api/vehicles/${mpv.id}`)
          .set('Authorization', `Bearer ${admTok}`)
          .send({ seats: 5 });
        expect(incRes.status).toBe(200);
        expect(Number(incRes.body.vehicle.seats)).toBe(5);
      });

      it('responds to negotiations cleanly even when trip_requests.vehicle_id is NULL or notification_id is passed as ID', async () => {
        const testApp = createApp();
        const alexLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'emp_alex', password: 'Emp@123' });
        const saraLogin = await request(testApp)
          .post('/api/auth/login')
          .send({ group_username: 'emp_sara', password: 'Emp@123' });
        const alexTok = alexLogin.body.token;
        const saraTok = saraLogin.body.token;

        const start = new Date(Date.now() + 14 * 3600_000).toISOString();
        const end = new Date(Date.now() + 15 * 3600_000).toISOString();
        const created = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${alexTok}`)
          .send({
            purpose: 'Pending Vehicle Trip',
            origin: 'HQ',
            destination: 'Plant 2',
            start_time: start,
            end_time: end,
            passenger_count: 1,
            passengers: [{ nickname: 'Alex' }],
          });
        expect(created.status).toBe(201);
        const tripId = Number(created.body.trip.id);

        // Request cancel/transfer negotiation
        const negRes = await request(testApp)
          .post(`/api/trips/${tripId}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'REQUEST_CANCEL', passengers: ['Sara'], origin: 'HQ', destination: 'CGK' });
        expect(negRes.status).toBe(201);
        const notifId = Number(negRes.body.notificationId);

        // Simulate trip_requests referencing a retired/deleted vehicle_id (LEFT JOIN vehicles must still resolve cleanly)
        const db = getDb();
        db.exec('PRAGMA foreign_keys = OFF;');
        db.prepare('UPDATE trip_requests SET vehicle_id = 99999 WHERE id = ?').run(tripId);
        db.exec('PRAGMA foreign_keys = ON;');

        // Respond using notification_id passed to /api/negotiations/:id/respond — must NOT 404!
        const rejRes = await request(testApp)
          .post(`/api/negotiations/${notifId}/respond`)
          .set('Authorization', `Bearer ${alexTok}`)
          .send({ decision: 'REJECT' });
        expect(rejRes.status).toBe(200);
        expect(rejRes.body.status).toBe('REJECTED');
      });

      it('exposes start/end odometer photos to Admin in calendar & audit APIs, keeps completed/cancelled/transferred trips on calendar for usage audit, and auto-prefills return time from route ETA', async () => {
        resetDbForTesting(':memory:');
        const testApp = createApp();
        const { getDayScheduleEvents } = await import('../src/components/DriverScheduleCalendar.tsx');

        const admLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
        const empLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const saraLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_sara', password: 'Emp@123' });
        const fmLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const drvLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });

        const admTok = admLogin.body.token;
        const empTok = empLogin.body.token;
        const saraTok = saraLogin.body.token;
        const fmTok = fmLogin.body.token;
        const drvTok = drvLogin.body.token;

        const vehRes = await request(testApp).get('/api/vehicles').set('Authorization', `Bearer ${admTok}`);
        const veh1 = vehRes.body.vehicles[0];
        const veh2 = vehRes.body.vehicles[1] || veh1;

        const baseDay = new Date(Date.now() + 24 * 3600000);
        baseDay.setHours(9, 0, 0, 0);
        const start1 = baseDay.toISOString();
        const end1 = new Date(baseDay.getTime() + 45 * 60000).toISOString();

        // 1. Create, approve, start (with start odo photo), and complete (with end odo photo) Trip 1
        const t1 = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empTok}`)
          .send({
            vehicle_id: veh1.id,
            purpose: 'Odo Photo & Calendar Audit Trip',
            origin: 'HQ Lobby',
            destination: 'SCBD Office',
            start_time: start1,
            end_time: end1,
            passenger_count: 1,
            passengers: [{ nickname: 'Alex' }],
          });
        expect(t1.status).toBe(201);
        const trip1Id = Number(t1.body.trip.id);

        await request(testApp)
          .post(`/api/approvals/${trip1Id}/decision`)
          .set('Authorization', `Bearer ${fmTok}`)
          .send({ decision: 'APPROVED', vehicle_id: veh1.id });
        await request(testApp)
          .post(`/api/approvals/${trip1Id}/decision`)
          .set('Authorization', `Bearer ${admTok}`)
          .send({ decision: 'APPROVED', vehicle_id: veh1.id });

        const startPhoto = 'data:image/jpeg;base64,/9j/START_ODO_SAMPLE==';
        const endPhoto = 'data:image/jpeg;base64,/9j/END_ODO_SAMPLE==';
        const sOdo = Number(veh1.current_odometer || 10000) + 5;
        const eOdo = sOdo + 32;

        const startRes = await request(testApp)
          .post(`/api/driver/trips/${trip1Id}/start`)
          .set('Authorization', `Bearer ${drvTok}`)
          .send({ start_odometer: sOdo, start_odometer_photo: startPhoto });
        expect(startRes.status).toBe(200);

        const compRes = await request(testApp)
          .post(`/api/driver/trips/${trip1Id}/complete`)
          .set('Authorization', `Bearer ${drvTok}`)
          .send({ end_odometer: eOdo, end_odometer_photo: endPhoto });
        expect(compRes.status).toBe(200);

        // 2. Create Trip 2 and transfer it via negotiation so we have a TRANSFERRED/CANCELLED history record + transferred target
        const start2 = new Date(baseDay.getTime() + 3 * 3600000).toISOString();
        const end2 = new Date(baseDay.getTime() + 4 * 3600000).toISOString();
        const t2 = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empTok}`)
          .send({
            vehicle_id: veh2.id,
            purpose: 'Transferable Audit Trip',
            origin: 'HQ Lobby',
            destination: 'Jababeka Plant',
            start_time: start2,
            end_time: end2,
            passenger_count: 1,
            passengers: [{ nickname: 'Alex' }],
          });
        expect(t2.status).toBe(201);
        const trip2Id = Number(t2.body.trip.id);

        const negReq = await request(testApp)
          .post(`/api/trips/${trip2Id}/negotiate`)
          .set('Authorization', `Bearer ${saraTok}`)
          .send({ action_type: 'REQUEST_CANCEL', passengers: ['Sara'], origin: 'HQ', destination: 'Airport' });
        expect(negReq.status).toBe(201);
        const negAccept = await request(testApp)
          .post(`/api/negotiations/${negReq.body.negotiationId}/respond`)
          .set('Authorization', `Bearer ${empTok}`)
          .send({ decision: 'ACCEPT' });
        expect(negAccept.status).toBe(200);
        const transferredTripId = Number(negAccept.body.transferredTripId);
        expect(transferredTripId).toBeGreaterThan(0);

        // 3. Admin /api/schedule/calendar returns COMPLETED + TRANSFERRED/CANCELLED + new transferred trip WITH odometer photos
        const admCal = await request(testApp).get('/api/schedule/calendar').set('Authorization', `Bearer ${admTok}`);
        expect(admCal.status).toBe(200);
        const calTrips = admCal.body.scheduleTrips as any[];
        const completedEntry = calTrips.find((x) => Number(x.id) === trip1Id);
        expect(completedEntry).toBeTruthy();
        expect(completedEntry.status).toBe('COMPLETED');
        expect(completedEntry.start_odometer).toBe(sOdo);
        expect(completedEntry.end_odometer).toBe(eOdo);
        expect(completedEntry.distance_km).toBe(32);
        expect(completedEntry.start_odometer_photo_url).toBe(startPhoto);
        expect(completedEntry.end_odometer_photo_url).toBe(endPhoto);

        const transferredOrig = calTrips.find((x) => Number(x.id) === trip2Id);
        expect(transferredOrig).toBeTruthy();
        expect(transferredOrig.status).toBe('CANCELLED');
        expect(Number(transferredOrig.transferred_to_trip_id)).toBe(transferredTripId);

        const transferredNew = calTrips.find((x) => Number(x.id) === transferredTripId);
        expect(transferredNew).toBeTruthy();
        expect(Number(transferredNew.transferred_from_trip_id)).toBe(trip2Id);

        // 4. Admin /api/schedule/audit also includes both odometer photos & transfer links
        const admAudit = await request(testApp).get('/api/schedule/audit?status=ALL').set('Authorization', `Bearer ${admTok}`);
        expect(admAudit.status).toBe(200);
        const auditCompleted = (admAudit.body.records as any[]).find((x) => Number(x.id) === trip1Id);
        expect(auditCompleted).toBeTruthy();
        expect(auditCompleted.start_odometer_photo_url).toBe(startPhoto);
        expect(auditCompleted.end_odometer_photo_url).toBe(endPhoto);

        // 5. getDayScheduleEvents keeps completed & transferred trips on the calendar with isHistory / isTransferred flags
        const pad2 = (n: number) => String(n).padStart(2, '0');
        const dateStr = `${baseDay.getFullYear()}-${pad2(baseDay.getMonth() + 1)}-${pad2(baseDay.getDate())}`;
        const dayEvents = getDayScheduleEvents(calTrips, dateStr);
        const evCompleted = dayEvents.find((e) => Number(e.trip.id) === trip1Id);
        const evTransferred = dayEvents.find((e) => Number(e.trip.id) === trip2Id);
        expect(evCompleted?.isHistory).toBe(true);
        expect(evTransferred?.isHistory).toBe(true);
        expect(evTransferred?.isTransferred).toBe(true);

        // 6. Verify App.tsx has route ETA auto-prefill (editable) & odometer photo lightbox hooks
        const fs = await import('node:fs');
        const path = await import('node:path');
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');
        expect(appTsx).toContain('computeEtaReturnMs');
        expect(appTsx).toContain('userEditedBookEndRef');
        expect(appTsx).toContain('id="audit-odometer-photos"');
        expect(appTsx).toContain('id="odometer-photo-lightbox"');
      });

      it('provides Driver trip route visibility, external navigation app chooser (Google Maps, Waze, Amap, Apple Maps, HERE WeGo), live GPS avatar tracking, and complete EN/ID/KO translations', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const { t } = await import('../src/utils/i18n.ts');

        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');
        const mapViewTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/MapView.tsx'), 'utf-8');

        // 1. Driver route & external Navigation App Chooser (Google Maps, Waze, Amap, Apple Maps, HERE WeGo, Copy Address)
        expect(appTsx).toContain('id="driver-nav-app-modal"');
        expect(appTsx).toContain('https://www.google.com/maps/dir/?api=1&destination=');
        expect(appTsx).toContain('https://waze.com/ul?');
        expect(appTsx).toContain('https://uri.amap.com/navigation?');
        expect(appTsx).toContain('https://maps.apple.com/?daddr=');
        expect(appTsx).toContain('https://share.here.com/r/mylocation/');
        expect(appTsx).toContain('driver-view-route-btn-');
        expect(appTsx).toContain('driver-navigate-btn-');

        // 2. Continuous live GPS watchPosition & in-app moving driver avatar with edge-triggered camera follow + slight zoom-out
        expect(appTsx).toContain('navigator.geolocation.watchPosition');
        expect(appTsx).toContain('driverTripInProgress={isDriverDispatchMap && driverTripInProgress}');
        expect(appTsx).toContain('followDriver={isDriverDispatchMap && (driverTripInProgress || isDriverOnline)}');
        expect(mapViewTsx).toContain('gf-live-driver-avatar-badge');
        expect(mapViewTsx).toContain('id="driver-map-route-bar"');
        expect(mapViewTsx).toContain('nearOrPastEdge');
        expect(mapViewTsx).toContain('latLngToContainerPoint');

        // 3. Complete EN -> ID & KO translation coverage including composite Label: Value and dynamic odometer strings
        const samples = [
          'Open Navigation App',
          'View Route on Map',
          'Navigate',
          'Live Trip Route',
          'Total Completed Trips',
          'Energy Type: Electric',
          'Recorded: 10:00',
          '2. Type Start Odometer Manually (km) * — Min: 12000 km',
        ];
        for (const phrase of samples) {
          expect(t(phrase, 'id')).not.toBe(phrase);
          expect(t(phrase, 'ko')).not.toBe(phrase);
        }
      });

      it('enforces trip-linked Petty Cash anti-fraud control, supports Indonesian Parkir Liar (no receipt), validates EV-only Charge EV, persists Document Scan format, and groups all 6 receipt report categories', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const { mapExpenseToReportCategory, RECEIPT_REPORT_CATEGORIES } = await import('../src/components/ReceiptReportSheet.tsx');

        resetDbForTesting(':memory:');
        const testApp = createApp();
        const db = getDb();

        const admRes = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const drvRes = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });
        expect(admRes.status).toBe(200);
        expect(empRes.status).toBe(200);
        expect(drvRes.status).toBe(200);

        const localAdmToken = admRes.body.token;
        const localEmpToken = empRes.body.token;
        const localDrvToken = drvRes.body.token;
        const drvProfileId = Number(drvRes.body.user.driver_profile_id || 1);

        // Identify a Gasoline vehicle and an Electric vehicle
        const gasVeh = db.prepare("SELECT id, energy_type FROM vehicles WHERE energy_type = 'Gasoline' LIMIT 1").get() as any;
        const evVeh = db.prepare("SELECT id, energy_type FROM vehicles WHERE energy_type = 'Electric' LIMIT 1").get() as any;
        expect(gasVeh).toBeTruthy();
        expect(evVeh).toBeTruthy();

        // Assign drv_budi to gasVeh for initial non-EV test
        db.prepare('UPDATE vehicles SET default_driver_id = NULL WHERE default_driver_id = ?').run(drvProfileId);
        db.prepare('UPDATE vehicles SET default_driver_id = ? WHERE id = ?').run(drvProfileId, gasVeh.id);

        // Create a real Trip Order for anti-fraud Petty Cash linking
        const startMs = Date.now() + 24 * 3600_000;
        const tripRes = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${localEmpToken}`)
          .send({
            vehicle_id: gasVeh.id,
            purpose: 'Visit PT ShinHeung Indonesia I',
            origin: 'PT Samsung Electronics Indonesia - Jababeka Plant',
            destination: 'PT ShinHeung Indonesia I (Lippo)',
            start_time: new Date(startMs).toISOString(),
            end_time: new Date(startMs + 2 * 3600_000).toISOString(),
            reservation_type: 'STANDARD_TRIP',
            passengers: [{ id: 1, nickname: 'Alex' }],
            passenger_nickname: '1. Alex',
          });
        expect(tripRes.status).toBe(201);
        const tripId = tripRes.body.tripId;

        // 1. Anti-fraud check: require_trip_order=true without trip_request_id MUST be rejected (400)
        const noTripReject = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            vehicle_id: gasVeh.id,
            require_trip_order: true,
            category: 'Parking',
            payment_source: 'PETTY_CASH',
            amount: 5000,
            no_receipt: 1,
            description: 'Parkir Liar tanpa order',
          });
        expect(noTripReject.status).toBe(400);
        expect(String(noTripReject.body.error || '').toLowerCase()).toContain('trip order');

        // 2. EV-only check: Charge EV ('Charging') on a Gasoline vehicle MUST be rejected (400)
        const nonEvChargeReject = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${localAdmToken}`)
          .send({
            vehicle_id: gasVeh.id,
            trip_request_id: tripId,
            category: 'Charging',
            payment_source: 'PETTY_CASH',
            amount: 45000,
            description: 'Invalid EV charge on gasoline car',
          });
        expect(nonEvChargeReject.status).toBe(400);
        expect(String(nonEvChargeReject.body.error || '').toLowerCase()).toContain('ev');

        // 3. Indonesian Parkir Liar (no_receipt=1) linked to valid Trip Order succeeds without photo!
        const parkirLiarRes = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            vehicle_id: gasVeh.id,
            trip_request_id: tripId,
            require_trip_order: true,
            category: 'Parking',
            payment_source: 'PETTY_CASH',
            no_receipt: 1,
            is_scanned: 0,
            amount: 5000,
            description: 'Parkir Liar Depan Ruko Cikarang',
          });
        expect(parkirLiarRes.status).toBe(201);
        expect(Number(parkirLiarRes.body.expense.no_receipt)).toBe(1);
        expect(Number(parkirLiarRes.body.expense.trip_request_id)).toBe(tripId);
        expect(parkirLiarRes.body.expense.receipt_data_url).toBeNull();

        // 4. Create a second Trip Order on the EV vehicle for testing Struk Charge EV
        const evTripRes = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${localEmpToken}`)
          .send({
            vehicle_id: evVeh.id,
            purpose: 'EV Trip to PT Samsung Research Indonesia (SRIN)',
            origin: 'PT Samsung Electronics Indonesia - Jababeka Plant',
            destination: 'PT Samsung Research Indonesia (SRIN)',
            start_time: new Date(startMs + 4 * 3600_000).toISOString(),
            end_time: new Date(startMs + 6 * 3600_000).toISOString(),
            reservation_type: 'STANDARD_TRIP',
            passengers: [{ id: 1, nickname: 'Alex' }],
            passenger_nickname: '1. Alex',
          });
        expect(evTripRes.status).toBe(201);
        const evTripId = evTripRes.body.tripId;

        // 5. Scanned receipt (is_scanned=1) across Toll, Gas, Car Care, Maintenance (Gas trip) + EV Charging (EV trip)
        const validScanJpg = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
        for (const entry of [
          { vehicle_id: gasVeh.id, trip_id: tripId, category: 'Toll', amount: 24000, desc: 'Tol Cikarang Barat' },
          { vehicle_id: gasVeh.id, trip_id: tripId, category: 'Gas', amount: 150000, desc: 'Pertamax Shell Lippo' },
          { vehicle_id: evVeh.id, trip_id: evTripId, category: 'Charging', amount: 65000, desc: 'SPKLU Fast Charging' },
          { vehicle_id: gasVeh.id, trip_id: tripId, category: 'Car Care', amount: 55000, desc: 'Cuci Mobil & Tambah Angin' },
          { vehicle_id: gasVeh.id, trip_id: tripId, category: 'Maintenance', amount: 850000, desc: 'Service Berkala 40.000 km' },
        ]) {
          const res = await request(testApp)
            .post('/api/expenses')
            .set('Authorization', `Bearer ${localAdmToken}`)
            .send({
              vehicle_id: entry.vehicle_id,
              trip_request_id: entry.trip_id,
              category: entry.category,
              payment_source: 'PETTY_CASH',
              no_receipt: 0,
              is_scanned: 1,
              amount: entry.amount,
              description: entry.desc,
              receipt_data_url: validScanJpg,
              receipt_filename: `SCAN_${entry.category.replace(/\s+/g, '_')}.jpg`,
            });
          expect(res.status).toBe(201);
          expect(Number(res.body.expense.is_scanned)).toBe(1);
        }

        // 6. GET /api/expenses returns joined Trip Order destination & all 6 categories cleanly
        const listRes = await request(testApp)
          .get('/api/expenses')
          .set('Authorization', `Bearer ${localAdmToken}`);
        expect(listRes.status).toBe(200);
        const linkedItems = listRes.body.expenses.filter(
          (e: any) => Number(e.trip_request_id) === tripId || Number(e.trip_request_id) === evTripId
        );
        expect(linkedItems.length).toBe(6);
        expect(linkedItems.some((e: any) => Number(e.no_receipt) === 1 && e.trip_destination?.includes('ShinHeung'))).toBe(true);
        expect(linkedItems.some((e: any) => e.category === 'Charging' && e.energy_type === 'Electric')).toBe(true);

        // 6. Verify 6-category report ordering & category mapper
        expect(RECEIPT_REPORT_CATEGORIES.map((c) => c.id)).toEqual([
          'Parking',
          'Toll',
          'Gas',
          'Charging',
          'Car Care',
          'Maintenance',
        ]);
        expect(mapExpenseToReportCategory('Parking')).toBe('Parking');
        expect(mapExpenseToReportCategory('Toll')).toBe('Toll');
        expect(mapExpenseToReportCategory('Gasoline')).toBe('Gas');
        expect(mapExpenseToReportCategory('EV Charging')).toBe('Charging');
        expect(mapExpenseToReportCategory('Cleaning')).toBe('Car Care');
        expect(mapExpenseToReportCategory('Car Care')).toBe('Car Care');
        expect(mapExpenseToReportCategory('Service')).toBe('Maintenance');
        expect(mapExpenseToReportCategory('Maintenance')).toBe('Maintenance');

        // 7. Verify frontend includes Document Scan processor, Gojek-style in-trip buttons, and Grouped Receipt Report tab
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');
        expect(appTsx).toContain('scanReceiptImageToDataUrl');
        expect(appTsx).toContain('id="btn-parkir-liar-toggle"');
        expect(appTsx).toContain('id="driver-expense-trip-select"');
        expect(appTsx).toContain('id="admin-expenses-tab-report"');
        expect(appTsx).toContain('<ReceiptReportSheet');
      }, 30000);

      it('supports Driver Home Base registration, Smart Commute (Home <-> Samsung Factory SEIN-P) with arrival confirmation & GPS verification, and flexible (unfixed) Commute Toll reimbursement capped at 1x per direction per day', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');

        resetDbForTesting(':memory:');
        const testApp = createApp();

        const admRes = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const fmRes = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const hwsRes = await request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
        const drvRes = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });
        expect(admRes.status).toBe(200);
        expect(empRes.status).toBe(200);
        expect(fmRes.status).toBe(200);
        expect(hwsRes.status).toBe(200);
        expect(drvRes.status).toBe(200);

        const localAdmToken = admRes.body.token;
        const localEmpToken = empRes.body.token;
        const localFmToken = fmRes.body.token;
        const localHwsToken = hwsRes.body.token;
        const localDrvToken = drvRes.body.token;
        const drvProfileId = Number(drvRes.body.user.driver_profile_id || 1);

        // 1. Register Driver Home Base (Fixed Starting Point) -> requires 2-stage FM (Stage 1) -> Head of WS (Stage 2) approval
        const homeLat = -6.241234;
        const homeLon = 107.001234;
        const drvHomeRes = await request(testApp)
          .post('/api/driver/home-location-requests')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            home_address: 'Perumahan Harapan Indah, Bekasi Barat',
            home_lat: homeLat,
            home_lon: homeLon,
          });
        expect(drvHomeRes.status).toBe(201);
        const regReqId = drvHomeRes.body.request.id;
        expect(drvHomeRes.body.request.request_type).toBe('REGISTER');
        expect(drvHomeRes.body.request.overall_status).toBe('PENDING_FM');

        // Driver CANNOT start morning commute before FM + HWS approve Home Base
        const blockedBeforeApprove = await request(testApp)
          .post('/api/driver/commute/start')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({ direction: 'TO_FACTORY', lat: homeLat, lon: homeLon });
        expect(blockedBeforeApprove.status).toBe(400);
        expect(blockedBeforeApprove.body.code).toBe('HOME_BASE_NOT_APPROVED');

        // Stage order lock: Head of WS CANNOT approve Stage 2 before FM approves Stage 1 (409)
        const earlyHws = await request(testApp)
          .post(`/api/driver/home-location-requests/${regReqId}/decision`)
          .set('Authorization', `Bearer ${localHwsToken}`)
          .send({ decision: 'APPROVED' });
        expect(earlyHws.status).toBe(409);

        // Stage 1: Fleet Manager approves -> status becomes PENDING_HWS
        const fmApproveHome = await request(testApp)
          .post(`/api/driver/home-location-requests/${regReqId}/decision`)
          .set('Authorization', `Bearer ${localFmToken}`)
          .send({ decision: 'APPROVED' });
        expect(fmApproveHome.status).toBe(200);
        expect(fmApproveHome.body.request.overall_status).toBe('PENDING_HWS');

        // Locked decision: FM cannot re-approve or reject after Stage 1 approval (409)
        const fmReDecide = await request(testApp)
          .post(`/api/driver/home-location-requests/${regReqId}/decision`)
          .set('Authorization', `Bearer ${localFmToken}`)
          .send({ decision: 'REJECTED' });
        expect(fmReDecide.status).toBe(409);

        // Stage 2: Head of WS approves -> Home Base becomes active & locked (home_verified = 1)
        const hwsApproveHome = await request(testApp)
          .post(`/api/driver/home-location-requests/${regReqId}/decision`)
          .set('Authorization', `Bearer ${localHwsToken}`)
          .send({ decision: 'APPROVED' });
        expect(hwsApproveHome.status).toBe(200);
        expect(hwsApproveHome.body.request.overall_status).toBe('APPROVED');
        expect(Number(hwsApproveHome.body.driver.home_verified)).toBe(1);
        expect(hwsApproveHome.body.driver.home_address).toContain('Harapan Indah');

        // Privacy check: general Employee cannot read Driver's Home address/coords in GET /api/drivers
        const empDriversRes = await request(testApp).get('/api/drivers').set('Authorization', `Bearer ${localEmpToken}`);
        expect(empDriversRes.status).toBe(200);
        const budiForEmp = empDriversRes.body.drivers.find((d: any) => d.id === drvProfileId);
        expect(budiForEmp.home_address).toBeNull();

        // 2. Strict 500m GPS check on Morning Commute Start: >500m away from Home Base MUST be rejected (400)
        const farStartRes = await request(testApp)
          .post('/api/driver/commute/start')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({ direction: 'TO_FACTORY', lat: -6.265, lon: 107.05 });
        expect(farStartRes.status).toBe(400);
        expect(farStartRes.body.code).toBe('OUTSIDE_HOME_GEOFENCE');

        // Morning Commute within 500m of Home Base -> succeeds (201)
        const startInRes = await request(testApp)
          .post('/api/driver/commute/start')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({ direction: 'TO_FACTORY', lat: homeLat, lon: homeLon });
        expect(startInRes.status).toBe(201);
        const commuteInId = startInRes.body.commute.id;
        expect(startInRes.body.commute.commute_type).toBe('COMMUTE_TO_FACTORY');
        expect(startInRes.body.commute.destination).toContain('SEIN-P');
        expect(startInRes.body.commute_status).toBe('COMMUTING_TO_FACTORY');

        // Strict 500m GPS check on Factory Arrival: Driver STILL at Home (>500m from SEIN-P) CANNOT confirm arrival!
        const farArriveFactoryRes = await request(testApp)
          .post(`/api/driver/commute/${commuteInId}/confirm-arrival`)
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({ lat: homeLat, lon: homeLon });
        expect(farArriveFactoryRes.status).toBe(400);
        expect(farArriveFactoryRes.body.code).toBe('OUTSIDE_FACTORY_GEOFENCE');

        // Confirm Arrival within 500m of Samsung Factory (SEIN-P: -6.288812, 107.134738) -> succeeds (200)
        const arriveInRes = await request(testApp)
          .post(`/api/driver/commute/${commuteInId}/confirm-arrival`)
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({ lat: -6.2889, lon: 107.1348 });
        expect(arriveInRes.status).toBe(200);
        expect(arriveInRes.body.confirmed).toBe(true);
        expect(arriveInRes.body.next_status).toBe('AT_FACTORY_ONLINE');
        expect(Number(arriveInRes.body.gps_verified)).toBe(1);
        expect(arriveInRes.body.arrival_time).toBeTruthy();

        // 3. Log Flexible Morning Toll (NOT locked/fixed amount — e.g. Rp 13.500)
        const tollInRes = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            trip_request_id: commuteInId,
            require_trip_order: true,
            category: 'Toll',
            payment_source: 'PETTY_CASH',
            amount: 13500,
            is_scanned: 1,
            description: 'Tol Berangkat (Bekasi Barat → Cikarang Barat)',
            receipt_data_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            receipt_filename: 'SCAN_tol_berangkat.jpg',
          });
        expect(tollInRes.status).toBe(201);

        // Anti-fraud: Duplicate 2nd Morning Toll on the same day MUST be rejected (400)
        const dupTollInRes = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            trip_request_id: commuteInId,
            require_trip_order: true,
            category: 'Toll',
            payment_source: 'PETTY_CASH',
            amount: 13500,
            description: 'Duplicate morning toll',
          });
        expect(dupTollInRes.status).toBe(400);

        // 4. Evening Commute: Driver taps Go Home (SEIN-P -> Registered Home)
        const startOutRes = await request(testApp)
          .post('/api/driver/commute/start')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({ direction: 'TO_HOME', lat: -6.2889, lon: 107.1348 });
        expect(startOutRes.status).toBe(201);
        const commuteOutId = startOutRes.body.commute.id;
        expect(startOutRes.body.commute.commute_type).toBe('COMMUTE_TO_HOME');
        expect(startOutRes.body.commute.destination).toContain('Harapan Indah');

        // Strict 500m GPS check on Home Arrival: Still at SEIN-P (>500m from Home) MUST be rejected (400)
        const farArriveHomeRes = await request(testApp)
          .post(`/api/driver/commute/${commuteOutId}/confirm-arrival`)
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({ lat: -6.2889, lon: 107.1348 });
        expect(farArriveHomeRes.status).toBe(400);
        expect(farArriveHomeRes.body.code).toBe('OUTSIDE_HOME_GEOFENCE');

        // Confirm Arrival within 500m of Home -> automatically Offline + GPS Verified
        const arriveOutRes = await request(testApp)
          .post(`/api/driver/commute/${commuteOutId}/confirm-arrival`)
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({ lat: homeLat, lon: homeLon });
        expect(arriveOutRes.status).toBe(200);
        expect(arriveOutRes.body.next_status).toBe('OFFLINE');
        expect(Number(arriveOutRes.body.gps_verified)).toBe(1);

        // 4b. Subsequent Home Base Change requires mandatory reason + 2-stage FM & HWS approval (old home stays active until approved)
        const changeNoReason = await request(testApp)
          .post('/api/driver/home-location-requests')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            home_address: 'Grand Wisata, Tambun Selatan',
            home_lat: -6.2785,
            home_lon: 107.0435,
          });
        expect(changeNoReason.status).toBe(400);

        const changeWithReason = await request(testApp)
          .post('/api/driver/home-location-requests')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            home_address: 'Grand Wisata, Tambun Selatan',
            home_lat: -6.2785,
            home_lon: 107.0435,
            reason: 'Pindah kontrakan dekat pintu tol Tambun',
          });
        expect(changeWithReason.status).toBe(201);
        expect(changeWithReason.body.request.request_type).toBe('CHANGE');
        expect(changeWithReason.body.request.overall_status).toBe('PENDING_FM');

        // 5. Log Flexible Evening Toll with a DIFFERENT amount (e.g. Rp 18.000 — proves toll fare is NOT locked/fixed!)
        const tollOutRes = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${localDrvToken}`)
          .send({
            trip_request_id: commuteOutId,
            require_trip_order: true,
            category: 'Toll',
            payment_source: 'PETTY_CASH',
            amount: 18000,
            is_scanned: 1,
            description: 'Tol Pulang (Cikarang Barat → Bekasi Barat)',
            receipt_data_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            receipt_filename: 'SCAN_tol_pulang.jpg',
          });
        expect(tollOutRes.status).toBe(201);

        // 6. Verify /api/expenses includes commute_type & GPS verification AND /api/schedule/calendar excludes commute orders
        const expListRes = await request(testApp).get('/api/expenses').set('Authorization', `Bearer ${localAdmToken}`);
        expect(expListRes.status).toBe(200);
        const morningExp = expListRes.body.expenses.find((e: any) => Number(e.trip_request_id) === commuteInId);
        const eveningExp = expListRes.body.expenses.find((e: any) => Number(e.trip_request_id) === commuteOutId);
        expect(morningExp?.trip_commute_type).toBe('COMMUTE_TO_FACTORY');
        expect(Number(morningExp?.trip_gps_verified)).toBe(1);
        expect(eveningExp?.trip_commute_type).toBe('COMMUTE_TO_HOME');
        expect(Number(eveningExp?.trip_gps_verified)).toBe(1);

        const calRes = await request(testApp).get('/api/schedule/calendar').set('Authorization', `Bearer ${localEmpToken}`);
        expect(calRes.status).toBe(200);
        expect(calRes.body.scheduleTrips.some((t: any) => Number(t.id) === commuteInId || Number(t.id) === commuteOutId)).toBe(false);

        // 7. Verify frontend UI hooks for Smart Commute, 2-Stage Home Base Approval & Strict GPS Lock
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');
        expect(appTsx).toContain('id="driver-smart-commute-card"');
        expect(appTsx).toContain('id="btn-commute-to-factory"');
        expect(appTsx).toContain('id="btn-commute-confirm-arrival"');
        expect(appTsx).toContain('id="btn-commute-go-home"');
        expect(appTsx).toContain('id="btn-driver-set-home"');
        expect(appTsx).toContain('id="driver-map-commute-banner"');
        expect(appTsx).toContain('id="driver-home-register-banner"');
        expect(appTsx).toContain('id="driver-status-home-btn"');
        expect(appTsx).toContain('id="input-driver-home-reason"');
        expect(appTsx).toContain('id="admin-expense-approval-center"');
        expect(appTsx).toContain('id="admin-expenses-tab-operational-funds"');
        expect(appTsx).toContain('id="admin-expenses-tab-topups"');
        expect(appTsx).toContain('id="admin-expenses-tab-home-locations"');
        const appShellTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/AppShell.tsx'), 'utf-8');
        expect(appShellTsx).toContain('id="admin-nav-expense-approvals"');
        expect(appShellTsx).toContain("'EXPENSE_APPROVALS'");
      }, 30000);

      it('enforces Head of WS approval for Executive Standby block (blocking driver & vehicle together), shows standby reason to employees, allows flexible Standby claims without Home-SEIN-P commute, and flags Over-Limit claims for HWS approval', async () => {
        const fs = await import('fs');
        const path = await import('path');

        resetDbForTesting(':memory:');
        const testApp = createApp();

        const fmRes = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const hwsRes = await request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const drvRes = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });
        expect(fmRes.status).toBe(200);
        expect(hwsRes.status).toBe(200);
        expect(empRes.status).toBe(200);
        expect(drvRes.status).toBe(200);

        const fmToken = fmRes.body.token;
        const hwsToken = hwsRes.body.token;
        const empToken = empRes.body.token;
        const drvToken = drvRes.body.token;
        const drvProfileId = Number(drvRes.body.user.driver_profile_id || 1);

        // 1. FM CANNOT directly deactivate a driver via PATCH /api/drivers/:id without Head of WS approval
        const directDeactivate = await request(testApp)
          .patch(`/api/drivers/${drvProfileId}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ availability_status: 'Inactive' });
        expect(directDeactivate.status).toBe(403);
        expect(directDeactivate.body.code).toBe('HWS_APPROVAL_REQUIRED');

        // 2. FM submits Executive Standby request with FM-defined expense limit (Rp 200.000) -> PENDING_HWS
        const createSb = await request(testApp)
          .post('/api/driver/standby-requests')
          .set('Authorization', `Bearer ${fmToken}`)
          .send({
            driver_profile_id: drvProfileId,
            purpose: 'Executive Escort',
            expense_limit: 200000,
            notes: 'Antar direksi ke bandara & hotel',
          });
        expect(createSb.status).toBe(201);
        const sbId = createSb.body.request.id;
        expect(createSb.body.request.status).toBe('PENDING_HWS');
        const dedicatedVehId = Number(createSb.body.request.vehicle_id);
        expect(dedicatedVehId).toBeGreaterThan(0);

        // 3. Head of WS approves -> BOTH driver AND dedicated vehicle are automatically blocked together!
        const approveSb = await request(testApp)
          .post(`/api/driver/standby-requests/${sbId}/decision`)
          .set('Authorization', `Bearer ${hwsToken}`)
          .send({ decision: 'APPROVED' });
        expect(approveSb.status).toBe(200);
        expect(approveSb.body.request.status).toBe('ACTIVE');
        expect(Number(approveSb.body.driver.is_standby_blocked)).toBe(1);
        expect(approveSb.body.driver.standby_purpose).toBe('Executive Escort');
        expect(approveSb.body.vehicle.status).toBe('Standby');
        expect(approveSb.body.vehicle.standby_reason).toBe('Executive Escort');

        // Duplicate decision by HWS is locked (409)
        const dupApproveSb = await request(testApp)
          .post(`/api/driver/standby-requests/${sbId}/decision`)
          .set('Authorization', `Bearer ${hwsToken}`)
          .send({ decision: 'REJECTED' });
        expect(dupApproveSb.status).toBe(409);

        // 4. Employee visibility: Users clearly see the car & driver are blocked for Executive Escort, without leaking personal fields
        const empVehs = await request(testApp).get('/api/vehicles').set('Authorization', `Bearer ${empToken}`);
        expect(empVehs.status).toBe(200);
        const blockedVeh = empVehs.body.vehicles.find((v: any) => Number(v.id) === dedicatedVehId);
        expect(blockedVeh.status).toBe('Standby');
        expect(Number(blockedVeh.default_driver_standby_blocked)).toBe(1);
        expect(blockedVeh.default_driver_standby_purpose).toBe('Executive Escort');

        const empDrvs = await request(testApp).get('/api/drivers').set('Authorization', `Bearer ${empToken}`);
        expect(empDrvs.status).toBe(200);
        const blockedDrvForEmp = empDrvs.body.drivers.find((d: any) => Number(d.id) === drvProfileId);
        expect(Number(blockedDrvForEmp.is_standby_blocked)).toBe(1);
        expect(blockedDrvForEmp.standby_purpose).toBe('Executive Escort');
        expect(blockedDrvForEmp.home_address).toBeNull();

        // 5. Flexible Standby Expense Claim (within Rp 200.000 limit) WITHOUT any regular Trip Order or Home <-> SEIN-P commute!
        const withinLimitExp = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            require_trip_order: true,
            standby_mode: true,
            standby_request_id: sbId,
            category: 'Toll',
            amount: 120000,
            description: 'Tol bandara escort direksi',
            receipt_data_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            receipt_filename: 'tol-bandara.jpg',
          });
        expect(withinLimitExp.status).toBe(201);
        expect(Number(withinLimitExp.body.expense.standby_request_id)).toBe(sbId);
        expect(Number(withinLimitExp.body.expense.is_over_limit)).toBe(0);
        expect(withinLimitExp.body.standby_budget.remaining).toBe(80000);

        // 6. Over-Limit Standby Expense Claim (Rp 150.000 -> total Rp 270.000 > Rp 200.000): allowed with Over-Limit flag + HWS approval gate!
        const overLimitExp = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            require_trip_order: true,
            standby_mode: true,
            standby_request_id: sbId,
            category: 'Parking',
            no_receipt: 1,
            amount: 150000,
            description: 'Parkir VIP & valet hotel',
          });
        expect(overLimitExp.status).toBe(201);
        const overExpId = overLimitExp.body.expense.id;
        expect(Number(overLimitExp.body.expense.is_over_limit)).toBe(1);
        expect(Number(overLimitExp.body.expense.over_limit_amount)).toBe(70000);
        expect(Number(overLimitExp.body.expense.requires_hws_approval)).toBe(1);
        expect(overLimitExp.body.expense.hws_approval_status).toBe('PENDING');

        // 7. FM CANNOT approve Over-Limit claim before Head of WS approves (409)
        const fmEarlyApprove = await request(testApp)
          .patch(`/api/expenses/${overExpId}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ approval_status: 'APPROVED' });
        expect(fmEarlyApprove.status).toBe(409);
        expect(fmEarlyApprove.body.code).toBe('HWS_OVER_LIMIT_APPROVAL_REQUIRED');

        // 8. Head of WS approves Over-Limit variance -> FM can now approve!
        const hwsApproveOver = await request(testApp)
          .post(`/api/expenses/${overExpId}/hws-decision`)
          .set('Authorization', `Bearer ${hwsToken}`)
          .send({ decision: 'APPROVED', notes: 'Approved for VIP escort' });
        expect(hwsApproveOver.status).toBe(200);
        expect(hwsApproveOver.body.expense.hws_approval_status).toBe('APPROVED');

        const fmApproveAfterHws = await request(testApp)
          .patch(`/api/expenses/${overExpId}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ approval_status: 'APPROVED', fare_assigned_amount: 150000 });
        expect(fmApproveAfterHws.status).toBe(200);
        expect(fmApproveAfterHws.body.expense.approval_status).toBe('APPROVED');

        // 9. FM adjusts limit and then Releases Standby -> BOTH driver & dedicated vehicle return to Active / Available!
        const adjLim = await request(testApp)
          .patch(`/api/driver/standby-requests/${sbId}/limit`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ expense_limit: 350000 });
        expect(adjLim.status).toBe(200);
        expect(Number(adjLim.body.request.expense_limit)).toBe(350000);

        const releaseSb = await request(testApp)
          .post(`/api/driver/standby-requests/${sbId}/release`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(releaseSb.status).toBe(200);
        expect(releaseSb.body.request.status).toBe('RELEASED');
        expect(Number(releaseSb.body.driver.is_standby_blocked)).toBe(0);
        expect(releaseSb.body.driver.availability_status).toBe('Active');
        expect(releaseSb.body.vehicle.status).toBe('Available');

        // 10. Verify Vehicle Deactivation (Reserved / Offline) blocks employee booking with 409 & auto-clears standby_reason when restored to Available
        const deactivateVeh = await request(testApp)
          .patch(`/api/vehicles/${dedicatedVehId}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ status: 'Deactivated', standby_reason: 'Reserved for Board VIP Escort' });
        expect(deactivateVeh.status).toBe(200);
        expect(deactivateVeh.body.vehicle.status).toBe('Deactivated');
        expect(deactivateVeh.body.vehicle.standby_reason).toBe('Reserved for Board VIP Escort');

        const futureStart = new Date(Date.now() + 4 * 3600_000).toISOString();
        const futureEnd = new Date(Date.now() + 6 * 3600_000).toISOString();
        const bookDeactivated = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empToken}`)
          .send({
            vehicle_id: dedicatedVehId,
            origin: 'Samsung SEIN-P',
            destination: 'Jakarta',
            purpose: 'Regular trip',
            passenger_count: 1,
            passenger_nickname: 'Alex',
            start_time: futureStart,
            end_time: futureEnd,
          });
        expect(bookDeactivated.status).toBe(409);
        expect(bookDeactivated.body.error).toMatch(/Deactivated|Board VIP Escort/i);

        const restoreVeh = await request(testApp)
          .patch(`/api/vehicles/${dedicatedVehId}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ status: 'Available' });
        expect(restoreVeh.status).toBe(200);
        expect(restoreVeh.body.vehicle.status).toBe('Available');
        expect(restoreVeh.body.vehicle.standby_reason).toBeNull();

        // 11. Verify frontend UI hooks for Executive Standby & GPS Locate Me on ALL maps (including Admin Fleet Map)
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');
        const mapViewTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/MapView.tsx'), 'utf-8');
        const calTsx = fs.readFileSync(path.resolve(__dirname, '../src/components/DriverScheduleCalendar.tsx'), 'utf-8');
        expect(appTsx).toContain('id="admin-expenses-tab-standby"');
        expect(appTsx).toContain('id="modal-driver-standby"');
        expect(appTsx).toContain('id="driver-standby-mode-banner"');
        expect(appTsx).toContain('id="driver-expense-standby-strip"');
        expect(appTsx).toContain('id="user-standby-availability-banner"');
        expect(appTsx).toContain('id="home-standby-availability-strip"');
        expect(appTsx).toContain('locateTrigger={mapLocateTrigger}');
        expect(appTsx).toContain('gf-input-with-icon');
        expect(mapViewTsx).toContain('pendingLocateMeRef');
        expect(mapViewTsx).toContain('locateTrigger = 0');
        expect(calTsx).toContain("t('Blocked for Priority Duty')");
      }, 30000);

      it('implements Operational Funds (Rp 2.5M/week Real Weekly Wallet), removes Reimbursement, keeps Parkir Liar with FM Approval, enforces Fare Assignment only for Parking & Toll, enforces mandatory receipt photos, tracks Low-Balance alerts & Ledger, and supports both Driver Top-Up Proposal & FM Custom Top-Up with Head of WS > Rp 2.5M/week gate', async () => {
        const fs = await import('fs');
        const path = await import('path');

        resetDbForTesting(':memory:');
        const testApp = createApp();

        const fmRes = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const hwsRes = await request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const drvRes = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });
        const fmToken = fmRes.body.token;
        const hwsToken = hwsRes.body.token;
        const empToken = empRes.body.token;
        const drvToken = drvRes.body.token;
        const drvProfileId = Number(drvRes.body.user.driver_profile_id || 1);
        const validJpg = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

        // 1. Default Operational Funds balance is Rp 2,500,000 / week per driver
        const initSummaryRes = await request(testApp)
          .get('/api/operational-funds/summary')
          .set('Authorization', `Bearer ${drvToken}`);
        expect(initSummaryRes.status).toBe(200);
        expect(initSummaryRes.body.summary.operational_funds_balance).toBe(2500000);
        expect(initSummaryRes.body.summary.weekly_operational_budget).toBe(2500000);
        expect(initSummaryRes.body.summary.is_low_balance).toBe(false);

        // 2. Mandatory Receipt Photo check: Gas without receipt is rejected (400 RECEIPT_PHOTO_REQUIRED)
        const gasNoReceipt = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            category: 'Gas',
            amount: 350000,
            description: 'Pertamax tanpa foto',
          });
        expect(gasNoReceipt.status).toBe(400);
        expect(gasNoReceipt.body.code).toBe('RECEIPT_PHOTO_REQUIRED');

        // Also reject no_receipt=1 on Gas (only Parkir Liar allows no_receipt=1)
        const gasForceNoReceipt = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            category: 'Gas',
            no_receipt: 1,
            amount: 350000,
            description: 'Gas force no receipt',
          });
        expect(gasForceNoReceipt.status).toBe(400);

        // 3. Gas & Maintenance do NOT require a Trip Order / Fare Assignment -> succeed with receipt photo!
        const gasRes = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            require_trip_order: true, // Ignored for Gas because Fare/Trip assignment is only for Parking & Toll!
            category: 'Gas',
            amount: 400000,
            description: 'Pertamax Shell Cikarang',
            receipt_data_url: validJpg,
            receipt_filename: 'gas-receipt.jpg',
          });
        expect(gasRes.status).toBe(201);
        expect(Number(gasRes.body.expense.fare_assignment_required)).toBe(0);
        expect(gasRes.body.expense.payment_source).toBe('OPERATIONAL_FUNDS');
        expect(gasRes.body.operational_funds_balance).toBe(2100000);

        // FM approves Gas -> balance stays at Rp 2.100.000 (Real Weekly Wallet, no auto-replenish!)
        const approveGas = await request(testApp)
          .patch(`/api/expenses/${gasRes.body.expense.id}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ approval_status: 'APPROVED' });
        expect(approveGas.status).toBe(200);
        expect(approveGas.body.expense.approval_status).toBe('APPROVED');
        expect(approveGas.body.expense.reimbursement_status).toBe('NOT_APPLICABLE');

        // Re-approving/rejecting already finalized expense is blocked (409)
        const doubleDecision = await request(testApp)
          .patch(`/api/expenses/${gasRes.body.expense.id}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ approval_status: 'REJECTED' });
        expect(doubleDecision.status).toBe(409);

        // 4. Parking & Toll DO require Trip Assignment + FM Fare Assignment!
        const parkingWithoutTrip = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            require_trip_order: true,
            category: 'Parking',
            no_receipt: 1,
            amount: 15000,
            description: 'Parkir Liar tanpa trip',
          });
        expect(parkingWithoutTrip.status).toBe(400);

        // Create a Trip Order for driver's vehicle
        const vehsRes = await request(testApp).get('/api/vehicles').set('Authorization', `Bearer ${empToken}`);
        const drvVeh = vehsRes.body.vehicles.find((v: any) => Number(v.default_driver_id) === drvProfileId) || vehsRes.body.vehicles[0];
        const tripStart = new Date(Date.now() + 2 * 3600_000).toISOString();
        const tripEnd = new Date(Date.now() + 4 * 3600_000).toISOString();
        const tripRes = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empToken}`)
          .send({
            vehicle_id: drvVeh.id,
            origin: 'Samsung SEIN-P',
            destination: 'Plaza Indonesia',
            purpose: 'Client Visit',
            passenger_count: 1,
            passenger_nickname: 'Alex',
            start_time: tripStart,
            end_time: tripEnd,
          });
        expect(tripRes.status).toBe(201);
        const tripId = tripRes.body.tripId;

        // Parkir Liar (no_receipt=1) linked to Trip succeeds without receipt photo, requires FM Fare Assignment!
        const parkirLiarRes = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            trip_request_id: tripId,
            require_trip_order: true,
            category: 'Parking',
            no_receipt: 1,
            amount: 25000,
            description: 'Parkir Liar Pinggir Jalan',
          });
        expect(parkirLiarRes.status).toBe(201);
        expect(Number(parkirLiarRes.body.expense.no_receipt)).toBe(1);
        expect(Number(parkirLiarRes.body.expense.fare_assignment_required)).toBe(1);
        expect(parkirLiarRes.body.operational_funds_balance).toBe(2075000);

        // FM approves Parkir Liar with Fare Assignment adjusted from Rp 25.000 -> Rp 15.000 (+Rp 10.000 reconciled back!)
        const fmFareApprove = await request(testApp)
          .patch(`/api/expenses/${parkirLiarRes.body.expense.id}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ approval_status: 'APPROVED', fare_assigned_amount: 15000, reason: 'Standard street parking fare' });
        expect(fmFareApprove.status).toBe(200);
        expect(Number(fmFareApprove.body.expense.amount)).toBe(15000);
        expect(Number(fmFareApprove.body.expense.fare_assigned_amount)).toBe(15000);
        expect(Number(fmFareApprove.body.expense.submitted_amount)).toBe(25000);
        expect(fmFareApprove.body.operational_funds_balance).toBe(2085000);

        // 5. Rejected expense refunds balance back to Operational Funds!
        const rejectTarget = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            category: 'Maintenance',
            amount: 100000,
            description: 'Duplicate wiper claim',
            receipt_data_url: validJpg,
            receipt_filename: 'wiper.jpg',
          });
        expect(rejectTarget.status).toBe(201);
        expect(rejectTarget.body.operational_funds_balance).toBe(1985000);

        const rejectRes = await request(testApp)
          .patch(`/api/expenses/${rejectTarget.body.expense.id}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ approval_status: 'REJECTED', reason: 'Duplicate receipt' });
        expect(rejectRes.status).toBe(200);
        expect(rejectRes.body.operational_funds_balance).toBe(2085000);

        // 6. Low-Balance Alert (< Rp 500.000) triggers when Maintenance pushes balance to Rp 385.000
        const bigMaintRes = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            category: 'Maintenance',
            amount: 1700000,
            description: 'Ganti Ban & Service Berkala',
            receipt_data_url: validJpg,
            receipt_filename: 'service.jpg',
          });
        expect(bigMaintRes.status).toBe(201);
        expect(bigMaintRes.body.operational_funds_balance).toBe(385000);
        expect(bigMaintRes.body.operational_summary.is_low_balance).toBe(true);

        // 7. Mechanism 1: Driver Proposes Top-Up (Rp 600.000) -> FM approves custom amount (Rp 500.000)
        const driverPropRes = await request(testApp)
          .post('/api/operational-funds/topup-requests')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({ requested_amount: 600000, notes: 'Saldo menipis setelah service' });
        expect(driverPropRes.status).toBe(201);
        const propId = driverPropRes.body.request.id;
        expect(driverPropRes.body.request.status).toBe('PENDING_FM');

        const fmApproveProp = await request(testApp)
          .post(`/api/operational-funds/topup-requests/${propId}/decision`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ decision: 'APPROVED', approved_amount: 500000, notes: 'Disetujui Rp 500rb dulu' });
        expect(fmApproveProp.status).toBe(200);
        expect(fmApproveProp.body.request.status).toBe('APPROVED');
        expect(fmApproveProp.body.operational_summary.operational_funds_balance).toBe(885000);
        expect(fmApproveProp.body.operational_summary.weekly_topup_total).toBe(500000);

        // 8. Mechanism 2: FM Directly Assigns Custom Amount (Rp 1.200.000 -> total weekly topup Rp 1.700.000 <= Rp 2.5M -> immediate!)
        const fmDirectWithinCap = await request(testApp)
          .post(`/api/drivers/${drvProfileId}/operational-funds-topup`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ amount: 1200000, mode: 'ADD', notes: 'Top-up mingguan langsung FM' });
        expect(fmDirectWithinCap.status).toBe(200);
        expect(fmDirectWithinCap.body.pending_hws_approval).toBe(false);
        expect(fmDirectWithinCap.body.operational_summary.operational_funds_balance).toBe(2085000);
        expect(fmDirectWithinCap.body.operational_summary.weekly_topup_total).toBe(1700000);

        // 9. Head of WS Approval Gate (> Rp 2.500.000/week): FM tries to add another Rp 1.000.000 (total Rp 2.700.000 > Rp 2.5M) -> PENDING_HWS!
        const fmDirectOverCap = await request(testApp)
          .post(`/api/drivers/${drvProfileId}/operational-funds-topup`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ amount: 1000000, mode: 'ADD', notes: 'Tambahan luar kota' });
        expect(fmDirectOverCap.status).toBe(202);
        expect(fmDirectOverCap.body.pending_hws_approval).toBe(true);
        const hwsTopupId = fmDirectOverCap.body.topup_request.id;
        expect(fmDirectOverCap.body.topup_request.status).toBe('PENDING_HWS');

        // FM cannot self-approve PENDING_HWS (403)
        const fmCannotSelfHws = await request(testApp)
          .post(`/api/operational-funds/topup-requests/${hwsTopupId}/decision`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ decision: 'APPROVED' });
        expect(fmCannotSelfHws.status).toBe(403);

        // Head of WS approves -> wallet credited +Rp 1.000.000 -> Rp 3.085.000!
        const hwsApproveTopup = await request(testApp)
          .post(`/api/operational-funds/topup-requests/${hwsTopupId}/decision`)
          .set('Authorization', `Bearer ${hwsToken}`)
          .send({ decision: 'APPROVED', notes: 'Disetujui untuk perjalanan luar kota' });
        expect(hwsApproveTopup.status).toBe(200);
        expect(hwsApproveTopup.body.request.status).toBe('APPROVED');
        expect(hwsApproveTopup.body.operational_summary.operational_funds_balance).toBe(3085000);

        // 10. Operational Funds Ledger records every deduction, fare adjustment, refund, and top-up
        const ledgerRes = await request(testApp)
          .get(`/api/operational-funds/ledger?driver_profile_id=${drvProfileId}`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(ledgerRes.status).toBe(200);
        const txTypes = ledgerRes.body.transactions.map((tx: any) => tx.tx_type);
        expect(txTypes).toContain('EXPENSE_DEDUCT');
        expect(txTypes).toContain('FARE_ADJUSTMENT');
        expect(txTypes).toContain('EXPENSE_REJECTED_REFUND');
        expect(txTypes).toContain('TOPUP_DRIVER_PROPOSAL');
        expect(txTypes).toContain('TOPUP_FM_DIRECT');

        // 11. Verify frontend removed Reimbursement tab and includes all Operational Funds UI hooks
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');
        expect(appTsx).not.toContain('id="admin-expenses-tab-reimbursement"');
        expect(appTsx).toContain('id="admin-expenses-tab-operational-funds"');
        expect(appTsx).toContain('id="admin-expenses-tab-topups"');
        expect(appTsx).toContain('id="modal-driver-topup-request"');
        expect(appTsx).toContain('id="modal-fm-direct-topup"');
        expect(appTsx).toContain('id="modal-fm-fare-assignment"');
        expect(appTsx).toContain('id="modal-operational-ledger"');
        expect(appTsx).toContain('id="driver-low-balance-alert"');
      }, 30000);
    });

    describe('In-Trip Quick Stops (Warung / Indomaret / Outlet) & Parkir Liar Confirmation', () => {
      it('records multi-stop GPS + timestamp + optional storefront photo + optional 1-tap passenger confirmation + linked Parkir Liar fare assignment', async () => {
        resetDbForTesting(':memory:');
        const testApp = createApp();

        const fmRes = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const hwsRes = await request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const drvRes = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });
        const fmToken = fmRes.body.token;
        const hwsToken = hwsRes.body.token;
        const empToken = empRes.body.token;
        const drvToken = drvRes.body.token;
        const drvProfileId = Number(drvRes.body.user.driver_profile_id || 1);
        const validJpg = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

        // 1. Create, dual-approve (FM + HWS), and start a trip (Point A -> Point B)
        const vehsRes = await request(testApp).get('/api/vehicles').set('Authorization', `Bearer ${empToken}`);
        const drvVeh = vehsRes.body.vehicles.find((v: any) => Number(v.default_driver_id) === drvProfileId) || vehsRes.body.vehicles[0];
        const tripStart = new Date(Date.now() + 60 * 60_000).toISOString();
        const tripEnd = new Date(Date.now() + 3 * 60 * 60_000).toISOString();

        const createTripRes = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empToken}`)
          .send({
            vehicle_id: drvVeh.id,
            origin: 'Samsung SEIN-P Factory',
            destination: 'SCBD Jakarta',
            purpose: 'Customer Meeting',
            passenger_count: 1,
            passenger_nickname: 'Alex',
            start_time: tripStart,
            end_time: tripEnd,
          });
        expect(createTripRes.status).toBe(201);
        const tripId = createTripRes.body.tripId;

        const fmApprove = await request(testApp)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ decision: 'APPROVED', vehicle_id: drvVeh.id, driver_id: drvProfileId });
        expect(fmApprove.status).toBe(200);

        const hwsApprove = await request(testApp)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${hwsToken}`)
          .send({ decision: 'APPROVED' });
        expect(hwsApprove.status).toBe(200);

        const startRes = await request(testApp)
          .post(`/api/driver/trips/${tripId}/start`)
          .set('Authorization', `Bearer ${drvToken}`)
          .send({ start_odometer: drvVeh.current_odometer || 10000, start_odometer_photo_url: validJpg });
        expect(startRes.status).toBe(200);

        // 2. Driver logs Stop #1 (Indomaret Jababeka) with GPS + optional storefront photo
        const stop1Res = await request(testApp)
          .post(`/api/driver/trips/${tripId}/stops`)
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            stop_category: 'Convenience Store',
            place_name: 'Indomaret Jababeka',
            notes: 'Passenger buying drinks',
            latitude: -6.28891,
            longitude: 107.15234,
            stop_photo_data_url: validJpg,
            stop_photo_filename: 'indomaret-storefront.jpg',
          });
        expect(stop1Res.status).toBe(201);
        const stop1Id = stop1Res.body.stop.id;
        expect(stop1Res.body.stop.stop_sequence).toBe(1);
        expect(stop1Res.body.stop.status).toBe('STOPPED');
        expect(Number(stop1Res.body.stop.gps_verified)).toBe(1);
        expect(stop1Res.body.stop.stop_photo_filename).toBe('indomaret-storefront.jpg');

        // Logging a simultaneous 2nd stop while Stop #1 is still active returns 409 STOP_ALREADY_ACTIVE
        const dupStopRes = await request(testApp)
          .post(`/api/driver/trips/${tripId}/stops`)
          .set('Authorization', `Bearer ${drvToken}`)
          .send({ stop_category: 'Warung', place_name: 'Warung Kopi' });
        expect(dupStopRes.status).toBe(409);
        expect(dupStopRes.body.code).toBe('STOP_ALREADY_ACTIVE');

        // 3. Passenger 1-tap confirms Stop #1
        const paxConfirmRes = await request(testApp)
          .post(`/api/trips/${tripId}/stops/${stop1Id}/confirm`)
          .set('Authorization', `Bearer ${empToken}`)
          .send({});
        expect(paxConfirmRes.status).toBe(200);
        expect(Number(paxConfirmRes.body.stop.passenger_confirmed)).toBe(1);

        // 4. Driver resumes Stop #1 with Parkir Liar Rp 5.000
        const resume1Res = await request(testApp)
          .post(`/api/driver/trips/${tripId}/stops/${stop1Id}/resume`)
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            has_parking: true,
            parking_amount: 5000,
            parking_note: 'Tukang parkir depan Indomaret',
          });
        expect(resume1Res.status).toBe(200);
        expect(resume1Res.body.stop.status).toBe('RESUMED');
        expect(typeof resume1Res.body.stop.duration_minutes).toBe('number');
        expect(resume1Res.body.expense).toBeTruthy();
        expect(Number(resume1Res.body.expense.trip_stop_id)).toBe(stop1Id);
        expect(Number(resume1Res.body.expense.amount)).toBe(5000);
        expect(Number(resume1Res.body.expense.no_receipt)).toBe(1);
        expect(Number(resume1Res.body.expense.fare_assignment_required)).toBe(1);
        expect(Number(resume1Res.body.expense.stop_passenger_confirmed)).toBe(1);
        expect(resume1Res.body.operational_funds_balance).toBe(2495000);

        // 5. Driver logs Stop #2 (Warung Makan) WITHOUT passenger confirmation & WITHOUT photo -> resumes with Parkir Liar Rp 3.000 ("GPS Only")
        const stop2Res = await request(testApp)
          .post(`/api/driver/trips/${tripId}/stops`)
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            stop_category: 'Warung',
            place_name: 'Warung Sederhana Cikarang',
            latitude: -6.2711,
            longitude: 107.1105,
          });
        expect(stop2Res.status).toBe(201);
        const stop2Id = stop2Res.body.stop.id;
        expect(stop2Res.body.stop.stop_sequence).toBe(2);

        const resume2Res = await request(testApp)
          .post(`/api/driver/trips/${tripId}/stops/${stop2Id}/resume`)
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            has_parking: true,
            parking_amount: 3000,
            parking_note: 'Parkir liar pinggir jalan',
          });
        expect(resume2Res.status).toBe(200);
        expect(Number(resume2Res.body.expense.stop_passenger_confirmed)).toBe(0);
        expect(resume2Res.body.operational_funds_balance).toBe(2492000);

        // 6. Verify GET /api/expenses, GET /api/trips, GET /api/driver/dispatches, and GET /api/schedule/audit all include stop metadata
        const expListRes = await request(testApp).get('/api/expenses').set('Authorization', `Bearer ${fmToken}`);
        expect(expListRes.status).toBe(200);
        const exp1 = expListRes.body.expenses.find((e: any) => Number(e.trip_stop_id) === stop1Id);
        const exp2 = expListRes.body.expenses.find((e: any) => Number(e.trip_stop_id) === stop2Id);
        expect(exp1).toBeTruthy();
        expect(exp1.stop_place_name).toBe('Indomaret Jababeka');
        expect(Number(exp1.stop_passenger_confirmed)).toBe(1);
        expect(exp1.stop_photo_data_url).toBe(validJpg);
        expect(exp2).toBeTruthy();
        expect(exp2.stop_place_name).toBe('Warung Sederhana Cikarang');
        expect(Number(exp2.stop_passenger_confirmed)).toBe(0);

        const tripsRes = await request(testApp).get('/api/trips').set('Authorization', `Bearer ${empToken}`);
        const paxTrip = tripsRes.body.trips.find((t: any) => Number(t.id) === tripId);
        expect(Array.isArray(paxTrip?.stops)).toBe(true);
        expect(paxTrip.stops.length).toBe(2);

        const dispatchesRes = await request(testApp).get('/api/driver/dispatches').set('Authorization', `Bearer ${drvToken}`);
        const drvDisp = dispatchesRes.body.dispatches.find((d: any) => Number(d.id) === tripId || Number(d.trip_request_id) === tripId);
        expect(Array.isArray(drvDisp?.stops)).toBe(true);
        expect(drvDisp.stops.length).toBe(2);

        const auditRes = await request(testApp).get('/api/schedule/audit').set('Authorization', `Bearer ${fmToken}`);
        const auditRec = auditRes.body.records.find((r: any) => Number(r.id) === tripId);
        expect(Array.isArray(auditRec?.stops)).toBe(true);
        expect(auditRec.stops.length).toBe(2);

        // 7. FM Fare Assignment approval works on stop-linked Parkir Liar claim
        const fmApproveStopExp = await request(testApp)
          .patch(`/api/expenses/${exp1.id}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ approval_status: 'APPROVED', fare_assigned_amount: 5000, reason: 'Verified via GPS + Passenger Confirmed' });
        expect(fmApproveStopExp.status).toBe(200);
        expect(fmApproveStopExp.body.expense.approval_status).toBe('APPROVED');

        // 8. Verify frontend hooks exist in src/App.tsx
        const fs = await import('fs');
        const path = await import('path');
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');
        expect(appTsx).toContain('id="modal-driver-log-stop"');
        expect(appTsx).toContain('id="modal-driver-resume-stop"');
        expect(appTsx).toContain('id="driver-trip-stops-section"');
        expect(appTsx).toContain('id="passenger-trip-stops-card"');
        expect(appTsx).toContain('id="audit-trip-stops"');
      }, 30000);
    });

    describe('5 Enterprise Fleet Features (Ganjil-Genap, Compliance/Pre-Trip, e-Toll & Dept Cost CSV, Driver Overtime, SOS & Ratings)', () => {
      it('verifies all 5 enterprise features end-to-end across APIs, CSV exports, and UI hooks', async () => {
        resetDbForTesting(':memory:');
        const testApp = createApp();

        const fmRes = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const hwsRes = await request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const drvRes = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });
        const fmToken = fmRes.body.token;
        const hwsToken = hwsRes.body.token;
        const empToken = empRes.body.token;
        const drvToken = drvRes.body.token;
        const drvProfileId = Number(drvRes.body.user.driver_profile_id || 1);
        const validJpg = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

        const vehsRes = await request(testApp).get('/api/vehicles').set('Authorization', `Bearer ${fmToken}`);
        const vehiclesList: any[] = vehsRes.body.vehicles || [];
        const gasVeh = vehiclesList.find((v) => v.energy_type === 'Gasoline') || vehiclesList[0];
        const evVeh = vehiclesList.find((v) => v.energy_type === 'Electric');
        expect(gasVeh).toBeTruthy();

        // -------------------------------------------------------------------
        // 1. Jakarta Ganjil-Genap Smart Dispatch
        // -------------------------------------------------------------------
        // Pick a guaranteed weekday morning restricted window in WIB: 2026-12-08 (Tuesday, EVEN date 8) 08:00–09:30 WIB
        const jktStart = '2026-12-08T08:00:00+07:00';
        const jktEnd = '2026-12-08T09:30:00+07:00';
        const availJkt = await request(testApp)
          .get(`/api/availability?start_time=${encodeURIComponent(jktStart)}&end_time=${encodeURIComponent(jktEnd)}&destination=${encodeURIComponent('SCBD Sudirman Jakarta')}`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(availJkt.status).toBe(200);
        const gasAvail = availJkt.body.vehicles.find((v: any) => v.id === gasVeh.id);
        expect(gasAvail.ganjil_genap.isJakartaZone).toBe(true);
        expect(gasAvail.ganjil_genap.isRestrictedWindow).toBe(true);
        expect(gasAvail.ganjil_genap.dateParity).toBe('EVEN');
        expect(['MATCH', 'MISMATCH']).toContain(gasAvail.ganjil_genap.status);
        if (evVeh) {
          const evAvail = availJkt.body.vehicles.find((v: any) => v.id === evVeh.id);
          expect(evAvail.ganjil_genap.status).toBe('EXEMPT_EV');
          // Even if patched with GANJIL, EV stays strictly Free Ganjil-Genap (EXEMPT)
          const patchEv = await request(testApp)
            .patch(`/api/vehicles/${evVeh.id}`)
            .set('Authorization', `Bearer ${fmToken}`)
            .send({ ganjil_genap_type: 'GANJIL' });
          expect(patchEv.status).toBe(200);
          expect(patchEv.body.vehicle.ganjil_genap_type).toBe('EXEMPT');
        }
        // FM arranges Gasoline vehicle explicitly as GANJIL -> conflicts with EVEN date 8 (MISMATCH)
        const setGanjil = await request(testApp)
          .patch(`/api/vehicles/${gasVeh.id}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ ganjil_genap_type: 'GANJIL' });
        expect(setGanjil.status).toBe(200);
        expect(setGanjil.body.vehicle.ganjil_genap_type).toBe('GANJIL');
        const availGanjil = await request(testApp)
          .get(`/api/availability?start_time=${encodeURIComponent(jktStart)}&end_time=${encodeURIComponent(jktEnd)}&destination=${encodeURIComponent('SCBD Sudirman Jakarta')}`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(availGanjil.body.vehicles.find((v: any) => v.id === gasVeh.id).ganjil_genap.status).toBe('MISMATCH');

        // FM switches same Gasoline vehicle to GENAP -> matches EVEN date 8 (MATCH)
        const setGenap = await request(testApp)
          .patch(`/api/vehicles/${gasVeh.id}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ ganjil_genap_type: 'GENAP' });
        expect(setGenap.status).toBe(200);
        expect(setGenap.body.vehicle.ganjil_genap_type).toBe('GENAP');
        const availGenap = await request(testApp)
          .get(`/api/availability?start_time=${encodeURIComponent(jktStart)}&end_time=${encodeURIComponent(jktEnd)}&destination=${encodeURIComponent('SCBD Sudirman Jakarta')}`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(availGenap.body.vehicles.find((v: any) => v.id === gasVeh.id).ganjil_genap.status).toBe('MATCH');

        // Non-Jakarta destination -> NOT_RESTRICTED
        const availCkr = await request(testApp)
          .get(`/api/availability?start_time=${encodeURIComponent(jktStart)}&end_time=${encodeURIComponent(jktEnd)}&destination=${encodeURIComponent('Samsung SEIN-P Cikarang')}`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(availCkr.body.vehicles[0].ganjil_genap.isRestrictedWindow).toBe(false);

        // -------------------------------------------------------------------
        // 2. Compliance & Preventive Maintenance Watchdog + Daily Pre-Trip Check
        // -------------------------------------------------------------------
        const in5Days = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);
        const past3Days = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);
        const patchVehComp = await request(testApp)
          .patch(`/api/vehicles/${gasVeh.id}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({
            stnk_expiry_date: in5Days,
            current_odometer: 19850,
            last_service_odometer: 10000,
            service_interval_km: 10000,
          });
        expect(patchVehComp.status).toBe(200);

        const patchDrvSim = await request(testApp)
          .patch(`/api/drivers/${drvProfileId}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ sim_type: 'SIM A', sim_expiry_date: past3Days });
        expect(patchDrvSim.status).toBe(200);

        const watchdogRes = await request(testApp)
          .get('/api/compliance/watchdog')
          .set('Authorization', `Bearer ${fmToken}`);
        expect(watchdogRes.status).toBe(200);
        const alertCats = watchdogRes.body.alerts.map((a: any) => a.category);
        expect(alertCats).toContain('STNK');
        expect(alertCats).toContain('SERVICE_KM');
        expect(alertCats).toContain('SIM');
        expect(watchdogRes.body.summary.expired).toBeGreaterThanOrEqual(1);

        // Renew driver SIM so driver is legally eligible for dispatch in subsequent steps
        await request(testApp)
          .patch(`/api/drivers/${drvProfileId}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ sim_type: 'SIM A', sim_expiry_date: '2028-12-31' });

        // Driver submits 15-second Daily Pre-Trip Check with an AC issue flagged
        const pretripRes = await request(testApp)
          .post('/api/driver/pretrip-check')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            vehicle_id: gasVeh.id,
            tires_ok: true,
            lights_ok: true,
            brakes_ok: true,
            ac_clean_ok: false,
            etoll_ready: true,
            notes: 'AC blower weak in rear row',
            issue_photo_data_url: validJpg,
            issue_photo_filename: 'ac-check.jpg',
          });
        expect(pretripRes.status).toBe(201);
        expect(pretripRes.body.check.overall_status).toBe('ISSUE_FLAGGED');

        const todayCheckRes = await request(testApp)
          .get('/api/driver/pretrip-check/today')
          .set('Authorization', `Bearer ${drvToken}`);
        expect(todayCheckRes.status).toBe(200);
        expect(todayCheckRes.body.check.id).toBe(pretripRes.body.check.id);

        // -------------------------------------------------------------------
        // 3. Per-Car e-Toll Tracking + Fuel Efficiency + Monthly Dept Cost Allocation CSV
        // -------------------------------------------------------------------
        const etollTopup = await request(testApp)
          .post(`/api/vehicles/${gasVeh.id}/etoll`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ tx_type: 'TOPUP', amount: 200000, etoll_card_number: '6032-9911-0001', notes: 'Initial e-Toll top-up' });
        expect(etollTopup.status).toBe(201);
        expect(etollTopup.body.etoll_balance).toBe(200000);

        const etollUse = await request(testApp)
          .post(`/api/vehicles/${gasVeh.id}/etoll`)
          .set('Authorization', `Bearer ${drvToken}`)
          .send({ tx_type: 'TOLL_USAGE', amount: 45000, notes: 'Tol Cikampek MBZ' });
        expect(etollUse.status).toBe(201);
        expect(etollUse.body.etoll_balance).toBe(155000);

        const etollGet = await request(testApp)
          .get(`/api/vehicles/${gasVeh.id}/etoll`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(etollGet.status).toBe(200);
        expect(etollGet.body.transactions.length).toBe(2);

        // Create, approve, start, and complete a trip (50 km driven) + log heavy fuel (15L -> 3.33 km/L -> LOW_EFFICIENCY!)
        const curMonth = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
        const tStart = new Date(Date.now() + 60 * 60_000).toISOString();
        const tEnd = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
        const tripCreate = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empToken}`)
          .send({
            vehicle_id: gasVeh.id,
            origin: 'Samsung SEIN-P Factory',
            destination: 'Plaza Indonesia Jakarta',
            purpose: 'Executive Meeting',
            passenger_count: 1,
            passenger_nickname: 'Alex',
            start_time: tStart,
            end_time: tEnd,
          });
        expect(tripCreate.status).toBe(201);
        const tripId = tripCreate.body.tripId;

        await request(testApp)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ decision: 'APPROVED', vehicle_id: gasVeh.id, driver_id: drvProfileId });
        await request(testApp)
          .post(`/api/trips/${tripId}/decision`)
          .set('Authorization', `Bearer ${hwsToken}`)
          .send({ decision: 'APPROVED' });

        await request(testApp)
          .post(`/api/driver/trips/${tripId}/start`)
          .set('Authorization', `Bearer ${drvToken}`)
          .send({ start_odometer: 19850, start_odometer_photo_url: validJpg });

        // -------------------------------------------------------------------
        // 5a. Emergency SOS Incident during active trip
        // -------------------------------------------------------------------
        const sosCreate = await request(testApp)
          .post('/api/driver/sos')
          .set('Authorization', `Bearer ${drvToken}`)
          .send({
            incident_type: 'FLAT_TIRE',
            description: 'Rear left tire punctured at KM 24 Tol Cikampek',
            vehicle_id: gasVeh.id,
            trip_request_id: tripId,
            latitude: -6.265,
            longitude: 107.095,
            photo_data_url: validJpg,
            photo_filename: 'flat-tire.jpg',
          });
        expect(sosCreate.status).toBe(201);
        const sosId = sosCreate.body.incident.id;
        expect(sosCreate.body.incident.status).toBe('OPEN');

        const sosAck = await request(testApp)
          .patch(`/api/sos-incidents/${sosId}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ status: 'ACKNOWLEDGED', resolution_notes: 'Backup car dispatched' });
        expect(sosAck.status).toBe(200);
        expect(sosAck.body.incident.status).toBe('ACKNOWLEDGED');

        const sosRes = await request(testApp)
          .patch(`/api/sos-incidents/${sosId}`)
          .set('Authorization', `Bearer ${fmToken}`)
          .send({ status: 'RESOLVED', resolution_notes: 'Tire replaced safely' });
        expect(sosRes.status).toBe(200);
        expect(sosRes.body.incident.status).toBe('RESOLVED');

        // Complete the trip (+50 km)
        const completeRes = await request(testApp)
          .post(`/api/driver/trips/${tripId}/complete`)
          .set('Authorization', `Bearer ${drvToken}`)
          .send({ end_odometer: 19900, end_odometer_photo_url: validJpg, parking_spot: 'Main Pool' });
        expect(completeRes.status).toBe(200);

        // Log 30L fuel so even including any seeded monthly km (~85 + 50 = 135km), km/L (< 7.0) flags LOW_EFFICIENCY
        const fuelLog = await request(testApp)
          .post('/api/fuel')
          .set('Authorization', `Bearer ${fmToken}`)
          .send({
            vehicle_id: gasVeh.id,
            litres: 30,
            cost: 420000,
            odometer_km: 19900,
            date_time: new Date().toISOString(),
          });
        expect(fuelLog.status).toBe(201);

        const costEffRes = await request(testApp)
          .get(`/api/analytics/cost-efficiency?month=${curMonth}`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(costEffRes.status).toBe(200);
        const gasEff = costEffRes.body.vehicle_efficiency.find((v: any) => v.vehicle_id === gasVeh.id);
        expect(gasEff.total_km).toBeGreaterThanOrEqual(50);
        expect(gasEff.efficiency_status).toBe('LOW_EFFICIENCY');
        expect(costEffRes.body.flagged_vehicles.length).toBeGreaterThanOrEqual(1);

        const costCsv = await request(testApp)
          .get(`/api/analytics/cost-allocation.csv?month=${curMonth}`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(costCsv.status).toBe(200);
        expect(costCsv.text).toContain('Department');
        expect(costCsv.text).toContain('Total Operational Funds (IDR)');

        // -------------------------------------------------------------------
        // 4. Driver Duty, Fatigue & Monthly Overtime CSV
        // -------------------------------------------------------------------
        const dutyRes = await request(testApp)
          .get(`/api/analytics/driver-duty?month=${curMonth}`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(dutyRes.status).toBe(200);
        const drvDuty = dutyRes.body.drivers.find((d: any) => d.driver_profile_id === drvProfileId);
        expect(drvDuty.work_days).toBeGreaterThanOrEqual(1);

        const otCsv = await request(testApp)
          .get(`/api/analytics/driver-overtime.csv?month=${curMonth}`)
          .set('Authorization', `Bearer ${fmToken}`);
        expect(otCsv.status).toBe(200);
        expect(otCsv.text).toContain('Overtime Hours');

        // -------------------------------------------------------------------
        // 5b. Post-Trip 1-Tap Passenger Rating
        // -------------------------------------------------------------------
        const rateRes = await request(testApp)
          .post(`/api/trips/${tripId}/rating`)
          .set('Authorization', `Bearer ${empToken}`)
          .send({ stars: 4, tags: ['On-Time', 'AC Issue'], comment: 'Driver punctual, rear AC needs check' });
        expect(rateRes.status).toBe(201);
        expect(rateRes.body.rating.car_issue_flagged).toBe(true);

        // Duplicate rating rejected with 409
        const dupRate = await request(testApp)
          .post(`/api/trips/${tripId}/rating`)
          .set('Authorization', `Bearer ${empToken}`)
          .send({ stars: 5 });
        expect(dupRate.status).toBe(409);

        const ratingsSum = await request(testApp)
          .get('/api/ratings/summary')
          .set('Authorization', `Bearer ${fmToken}`);
        expect(ratingsSum.status).toBe(200);
        expect(ratingsSum.body.recent.length).toBeGreaterThanOrEqual(1);

        // Verify all frontend hooks exist in src/App.tsx
        const fs = await import('fs');
        const path = await import('path');
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');
        expect(appTsx).toContain('id="dispatch-ganjil-genap-banner"');
        expect(appTsx).toContain('id="dispatch-driver-duty-badge"');
        expect(appTsx).toContain('id="compliance-watchdog-banner"');
        expect(appTsx).toContain('id="modal-driver-pretrip-check"');
        expect(appTsx).toContain('id="modal-driver-sos"');
        expect(appTsx).toContain('id="admin-sos-alert-banner"');
        expect(appTsx).toContain('id="modal-vehicle-etoll"');
        expect(appTsx).toContain('id="analytics-enterprise-suite"');
        expect(appTsx).toContain('id="passenger-rate-trip-card"');
        expect(appTsx).toContain('id="modal-passenger-rate-trip"');
      }, 30000);
    });

    describe('Native Android APK (GalaxyFleet.apk) Background GPS, Extended Session, CORS & Download', () => {
      it('supports 30-day APK login sessions, WebView CORS, screen-off BACKGROUND GPS reporting (/api/driver/location & /api/gps/report), APK download, and native bridge hooks', async () => {
        resetDbForTesting(':memory:');
        const testApp = createApp();

        // 1. CORS preflight for Android WebView / galaxyfleet.web.id
        const corsRes = await request(testApp)
          .options('/api/health')
          .set('Origin', 'https://galaxyfleet.web.id')
          .set('Access-Control-Request-Method', 'POST')
          .set('Access-Control-Request-Headers', 'Authorization, Content-Type, X-Client-Platform');
        expect(corsRes.status).toBe(204);
        expect(corsRes.headers['access-control-allow-origin']).toBe('https://galaxyfleet.web.id');
        expect(corsRes.headers['access-control-allow-headers']).toContain('X-Client-Platform');

        // 2. Android APK login receives 30-day session TTL (vs 24h browser default)
        const apkLogin = await request(testApp)
          .post('/api/auth/login')
          .set('X-Client-Platform', 'android-apk')
          .set('User-Agent', 'GalaxyFleetAndroidAPK/1.0')
          .send({ group_username: 'drv_budi', password: 'Driver@123' });
        expect(apkLogin.status).toBe(200);
        const drvApkToken = apkLogin.body.token;
        const { hashSessionKey } = await import('../src/server/auth.ts');
        const db = getDb();
        const sessionKey = String(drvApkToken).split('.')[0];
        const sessionRow = db
          .prepare('SELECT created_at, expires_at FROM sessions WHERE token = ?')
          .get(hashSessionKey(sessionKey)) as { created_at: number; expires_at: number };
        expect(sessionRow).toBeDefined();
        expect(sessionRow.expires_at - sessionRow.created_at).toBeGreaterThanOrEqual(29 * 24 * 3600 * 1000);

        // 2b. Regression: driver Home Base request must appear in FM and HWS approval lists
        const homeSubmit = await request(testApp)
          .post('/api/driver/home-location-requests')
          .set('Authorization', `Bearer ${drvApkToken}`)
          .send({ home_address: 'Jl. Pangeran Jayakarta, Kab Bekasi', home_lat: -6.29, home_lon: 107.15 });
        expect(homeSubmit.status).toBe(201);
        const fmLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const hwsLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
        for (const tk of [fmLogin.body.token, hwsLogin.body.token]) {
          const lst = await request(testApp).get('/api/driver/home-location-requests').set('Authorization', `Bearer ${tk}`);
          expect(lst.status).toBe(200);
          expect(lst.body.requests.some((r: any) => r.overall_status === 'PENDING_FM')).toBe(true);
        }

        // 3. Driver GPS endpoints (/api/driver/location and /api/gps/report) record FOREGROUND & screen-off BACKGROUND pings, auto-linking dedicated vehicle_id and updating user_locations
        const fgLoc = await request(testApp)
          .post('/api/driver/location')
          .set('Authorization', `Bearer ${drvApkToken}`)
          .set('X-Client-Platform', 'android-apk')
          .send({
            latitude: -6.3012,
            longitude: 107.1534,
            accuracy_meters: 8,
            captured_at: new Date().toISOString(),
            permission_state: 'GRANTED',
            phone_state: 'FOREGROUND',
          });
        expect(fgLoc.status).toBe(201);
        expect(fgLoc.body.report.phone_state).toBe('FOREGROUND');
        expect(fgLoc.body.report.vehicle_id).toBeTruthy();

        const bgLoc = await request(testApp)
          .post('/api/gps/report')
          .set('Authorization', `Bearer ${drvApkToken}`)
          .set('X-Client-Platform', 'android-apk')
          .send({
            latitude: -6.2988,
            longitude: 107.1499,
            accuracy_meters: 11,
            capture_time: new Date().toISOString(),
            permission_state: 'GRANTED',
            phone_state: 'BACKGROUND',
          });
        expect(bgLoc.status).toBe(201);
        expect(bgLoc.body.report.phone_state).toBe('BACKGROUND');
        expect(bgLoc.body.report.vehicle_id).toBeTruthy();

        const userLocRow = db.prepare('SELECT latitude, longitude FROM user_locations WHERE user_id = ?').get(apkLogin.body.user.id) as { latitude: number; longitude: number } | undefined;
        expect(userLocRow).toBeDefined();
        expect(userLocRow!.latitude).toBeCloseTo(-6.2988, 4);

        // 4. Unauthenticated APK download, OTA version manifest & remote alert sound routes
        const apkDl = await request(testApp).get('/GalaxyFleet.apk');
        expect(apkDl.status).toBe(200);
        expect(apkDl.headers['content-type']).toContain('application/vnd.android.package-archive');
        expect(apkDl.headers['content-disposition']).toContain('GalaxyFleet.apk');

        const verRes = await request(testApp).get('/api/app/version');
        expect(verRes.status).toBe(200);
        expect(verRes.body.versionCode).toBe(12);
        expect(verRes.body.versionName).toBe('1.9.0');
        expect(verRes.body.soundVersion).toBeTruthy();
        expect(verRes.body.apkUrl).toBe('/GalaxyFleet.apk');
        expect(verRes.body.downloadUrl).toBe('/api/app/download-apk?v=1.9.0&c=12');
        expect(Array.isArray(verRes.body.whatsNew)).toBe(true);
        expect(verRes.body.whatsNew.length).toBeGreaterThanOrEqual(4);

        const versionedApkDl = await request(testApp).get(verRes.body.downloadUrl);
        expect(versionedApkDl.status).toBe(200);
        expect(versionedApkDl.headers['content-type']).toContain('application/vnd.android.package-archive');
        expect(versionedApkDl.headers['content-disposition']).toContain('GalaxyFleet-v1.9.0.apk');
        expect(versionedApkDl.headers['cache-control']).toContain('no-store');
        expect(versionedApkDl.headers['x-galaxyfleet-version']).toBe('1.9.0');

        const notifyWavRes = await request(testApp).get('/api/app/sound/notify.wav');
        expect(notifyWavRes.status).toBe(200);
        expect(notifyWavRes.headers['content-type']).toContain('audio/wav');

        const urgentWavRes = await request(testApp).get('/api/app/sound/urgent.wav');
        expect(urgentWavRes.status).toBe(200);
        expect(urgentWavRes.headers['content-type']).toContain('audio/wav');

        // 4b. Zero-500 smoke sweep across core GET endpoints for FM, HWS & DRV
        const coreEndpoints = [
          '/api/health',
          '/api/trips',
          '/api/vehicles',
          '/api/drivers',
          '/api/notifications',
          '/api/driver/home-location-requests',
          '/api/driver/standby-requests',
          '/api/operational-funds/topup-requests',
          '/api/sos-incidents',
        ];
        for (const ep of coreEndpoints) {
          const rFm = await request(testApp).get(ep).set('Authorization', `Bearer ${fmLogin.body.token}`);
          expect(rFm.status).toBeLessThan(500);
          const rHws = await request(testApp).get(ep).set('Authorization', `Bearer ${hwsLogin.body.token}`);
          expect(rHws.status).toBeLessThan(500);
        }

        // 4c. Regression: Driver must NOT see a trip in /api/driver/dispatches after FM Stage-1 approval; ONLY after Head of WS Stage-2 approval
        const empLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const startIso = new Date(Date.now() + 4 * 3600_000).toISOString();
        const endIso = new Date(Date.now() + 6 * 3600_000).toISOString();
        const tripReq = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empLogin.body.token}`)
          .send({
            vehicle_id: 1,
            purpose: 'Vendor Visit ShinHeung Lippo',
            origin: 'Samsung Electronics Indonesia (SEIN-P)',
            destination: 'PT ShinHeung Indonesia I (Lippo Cikarang)',
            origin_lat: -6.288812,
            origin_lon: 107.134738,
            dest_lat: -6.3455,
            dest_lon: 107.1475,
            start_time: startIso,
            end_time: endIso,
            passenger_count: 1,
          });
        expect(tripReq.status).toBe(201);
        const gatedTripId = tripReq.body.tripId;

        // Stage 0: Head of WS MUST NOT be able to reject (or approve) before Fleet Manager approves Stage 1
        const hwsPrematureReject = await request(testApp)
          .post(`/api/trips/${gatedTripId}/decision`)
          .set('Authorization', `Bearer ${hwsLogin.body.token}`)
          .send({ decision: 'REJECTED', reason: 'Premature HWS reject before FM' });
        expect(hwsPrematureReject.status).toBe(400);

        // Stage 1: FM approves with adjusted approved_start_time -> still PENDING_APPROVAL awaiting HWS -> Driver must NOT see it yet
        const adjustedStartIso = new Date(Date.now() + 4.5 * 3600_000).toISOString();
        const adjustedEndIso = new Date(Date.now() + 6.5 * 3600_000).toISOString();
        const fmStage1 = await request(testApp)
          .post(`/api/trips/${gatedTripId}/decision`)
          .set('Authorization', `Bearer ${fmLogin.body.token}`)
          .send({
            decision: 'APPROVED',
            vehicle_id: 1,
            driver_profile_id: 1,
            approved_start_time: adjustedStartIso,
            approved_end_time: adjustedEndIso,
            reason: 'FM Stage 1 OK',
          });
        expect(fmStage1.status).toBe(200);
        expect(fmStage1.body.status).toBe('PENDING_APPROVAL');
        const updatedTripRow = db.prepare('SELECT start_time, end_time FROM trip_requests WHERE id = ?').get(gatedTripId) as { start_time: string; end_time: string };
        expect(updatedTripRow.start_time).toBe(adjustedStartIso);
        expect(updatedTripRow.end_time).toBe(adjustedEndIso);

        const drvBeforeHws = await request(testApp)
          .get('/api/driver/dispatches')
          .set('Authorization', `Bearer ${drvApkToken}`);
        expect(drvBeforeHws.status).toBe(200);
        expect(drvBeforeHws.body.dispatches.some((d: any) => Number(d.trip_request_id) === Number(gatedTripId))).toBe(false);

        // Stage 2: Head of WS approves -> APPROVED -> Driver MUST receive it now
        const hwsStage2 = await request(testApp)
          .post(`/api/trips/${gatedTripId}/decision`)
          .set('Authorization', `Bearer ${hwsLogin.body.token}`)
          .send({ decision: 'APPROVED', reason: 'HWS Final Approved' });
        expect(hwsStage2.status).toBe(200);
        expect(hwsStage2.body.status).toBe('APPROVED');

        const drvAfterHws = await request(testApp)
          .get('/api/driver/dispatches')
          .set('Authorization', `Bearer ${drvApkToken}`);
        expect(drvAfterHws.status).toBe(200);
        expect(drvAfterHws.body.dispatches.some((d: any) => Number(d.trip_request_id) === Number(gatedTripId))).toBe(true);

        // 4d. Role-based session rules:
        // - Driver (DRV) stays signed in even after 48h+ idle and only expires when Driver signs out manually
        const stale48h = Date.now() - 48 * 3600 * 1000;
        db.prepare('UPDATE sessions SET last_active_at = ? WHERE token = ?').run(stale48h, hashSessionKey(sessionKey));
        const drvStillValid = await request(testApp)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${drvApkToken}`)
          .set('X-Client-Platform', 'android-apk')
          .set('X-Background-Poll', '1');
        expect(drvStillValid.status).toBe(200);

        const drvManualLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });
        expect(drvManualLogin.status).toBe(200);
        const drvLogoutRes = await request(testApp)
          .post('/api/auth/logout')
          .set('Authorization', `Bearer ${drvManualLogin.body.token}`);
        expect(drvLogoutRes.status).toBe(200);
        const drvAfterLogout = await request(testApp)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${drvManualLogin.body.token}`);
        expect(drvAfterLogout.status).toBe(401);

        // - Non-Drivers (EMP, FM, HWS, ADM) stay signed in across 9-hour workday (07:00-16:00) and expire after > 9 hours idle (even on Android APK & despite background polls)
        const admLogin = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
        expect(admLogin.status).toBe(200);
        const nonDriverRoles = [
          { label: 'EMP', token: empLogin.body.token },
          { label: 'FM', token: fmLogin.body.token },
          { label: 'HWS', token: hwsLogin.body.token },
          { label: 'ADM', token: admLogin.body.token },
        ];
        for (const nr of nonDriverRoles) {
          const sk = hashSessionKey(String(nr.token).split('.')[0]);
          const rowBefore = db.prepare('SELECT last_active_at, created_at, expires_at FROM sessions WHERE token = ?').get(sk) as {
            last_active_at: number;
            created_at: number;
            expires_at: number;
          };
          expect(rowBefore.expires_at - rowBefore.created_at).toBeLessThanOrEqual(25 * 3600 * 1000);

          // Passive background poll after 8h30m idle MUST still succeed AND must NOT refresh last_active_at
          const eightHalfHoursAgo = Date.now() - (8 * 60 + 30) * 60 * 1000;
          db.prepare('UPDATE sessions SET last_active_at = ? WHERE token = ?').run(eightHalfHoursAgo, sk);
          const passiveRes = await request(testApp)
            .get('/api/notifications')
            .set('Authorization', `Bearer ${nr.token}`)
            .set('X-Client-Platform', 'android-apk')
            .set('X-Background-Poll', '1');
          expect(passiveRes.status).toBe(200);
          const rowAfterPassive = db.prepare('SELECT last_active_at FROM sessions WHERE token = ?').get(sk) as { last_active_at: number };
          expect(rowAfterPassive.last_active_at).toBe(eightHalfHoursAgo);

          // Simulate 9h 5m idle -> both passive poll and active request reject with 401 SESSION_IDLE_EXPIRED
          const idle9h5m = Date.now() - (9 * 60 + 5) * 60 * 1000;
          db.prepare('UPDATE sessions SET last_active_at = ? WHERE token = ?').run(idle9h5m, sk);
          const expiredPoll = await request(testApp)
            .get('/api/notifications')
            .set('Authorization', `Bearer ${nr.token}`)
            .set('X-Client-Platform', 'android-apk')
            .set('X-Background-Poll', '1');
          expect(expiredPoll.status).toBe(401);
          expect(expiredPoll.body.code).toBe('SESSION_IDLE_EXPIRED');

          const expiredActive = await request(testApp)
            .get('/api/trips')
            .set('Authorization', `Bearer ${nr.token}`)
            .set('X-Client-Platform', 'android-apk');
          expect(expiredActive.status).toBe(401);
        }

        // 4e. v1.5.0 Background Notification Engine:
        // - Repeating 2-min departure reminders (T-10 min until boarding confirmed)
        // - Driver T-10 / T-5 mobilization reminders
        // - Pending approval reminders (T-60 min) for FM & HWS
        // - A1 session-gated push delivery (suppressed when idle > 30m for non-drivers, active for non-signed-out Drivers)
        const freshEmp = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        const freshFm = await request(testApp).post('/api/auth/login').send({ group_username: 'fleetmgr', password: 'Fleet@123' });
        const freshHws = await request(testApp).post('/api/auth/login').send({ group_username: 'hws_head', password: 'Hws@123' });
        expect(freshEmp.status).toBe(200);
        expect(freshFm.status).toBe(200);
        expect(freshHws.status).toBe(200);

        const remStartIso = new Date(Date.now() + 8 * 60_000).toISOString();
        const remEndIso = new Date(Date.now() + 90 * 60_000).toISOString();
        const remTripCreate = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${freshEmp.body.token}`)
          .send({
            vehicle_id: 1,
            purpose: 'Repeating 10-Min Reminder Check',
            origin: 'Samsung Electronics Indonesia (SEIN-P)',
            destination: 'PT ShinHeung Indonesia I (Lippo Cikarang)',
            origin_lat: -6.288812,
            origin_lon: 107.134738,
            dest_lat: -6.3455,
            dest_lon: 107.1475,
            start_time: remStartIso,
            end_time: remEndIso,
            passenger_count: 1,
            urgent_reason: 'Immediate vendor meeting',
          });
        expect(remTripCreate.status).toBe(201);
        const remTripId = Number(remTripCreate.body.tripId);

        const remFmApprove = await request(testApp)
          .post(`/api/trips/${remTripId}/decision`)
          .set('Authorization', `Bearer ${freshFm.body.token}`)
          .send({ decision: 'APPROVED', vehicle_id: 1, driver_profile_id: 1, reason: 'FM OK' });
        expect(remFmApprove.status).toBe(200);
        const remHwsApprove = await request(testApp)
          .post(`/api/trips/${remTripId}/decision`)
          .set('Authorization', `Bearer ${freshHws.body.token}`)
          .send({ decision: 'APPROVED', reason: 'HWS OK' });
        expect(remHwsApprove.status).toBe(200);

        // Trigger #1 (T-8m): Passenger gets 1st reminder + Driver gets T-10 stage 1
        const poll1 = await request(testApp).get('/api/notifications').set('Authorization', `Bearer ${freshEmp.body.token}`);
        expect(poll1.status).toBe(200);
        const paxCount1 = (
          db
            .prepare("SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND related_entity_id = ? AND trigger_type = 'TRIP_10MIN_DEPARTURE_REMINDER'")
            .get(freshEmp.body.user.id, remTripId) as { c: number }
        ).c;
        const drvCount1 = (
          db
            .prepare("SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND related_entity_id = ? AND trigger_type = 'DRIVER_10MIN_DEPARTURE_REMINDER'")
            .get(apkLogin.body.user.id, remTripId) as { c: number }
        ).c;
        expect(paxCount1).toBe(1);
        expect(drvCount1).toBe(1);

        // Rewind 3 min -> Trigger #2: Passenger receives 2nd constant reminder; Driver stage 1 stays 1
        db.prepare('UPDATE trip_requests SET last_reminder_sent_at = ? WHERE id = ?').run(new Date(Date.now() - 3 * 60_000).toISOString(), remTripId);
        await request(testApp).get('/api/notifications').set('Authorization', `Bearer ${freshEmp.body.token}`);
        const paxCount2 = (
          db
            .prepare("SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND related_entity_id = ? AND trigger_type = 'TRIP_10MIN_DEPARTURE_REMINDER'")
            .get(freshEmp.body.user.id, remTripId) as { c: number }
        ).c;
        const drvCountStill1 = (
          db
            .prepare("SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND related_entity_id = ? AND trigger_type = 'DRIVER_10MIN_DEPARTURE_REMINDER'")
            .get(apkLogin.body.user.id, remTripId) as { c: number }
        ).c;
        expect(paxCount2).toBe(2);
        expect(drvCountStill1).toBe(1);

        // Move start_time to T+4m -> Trigger #3: Driver gets T-5 min mobilization stage 2
        db.prepare('UPDATE trip_requests SET start_time = ? WHERE id = ?').run(new Date(Date.now() + 4 * 60_000).toISOString(), remTripId);
        await request(testApp).get('/api/notifications').set('Authorization', `Bearer ${apkLogin.body.token}`);
        const drvCount2 = (
          db
            .prepare("SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND related_entity_id = ? AND trigger_type = 'DRIVER_10MIN_DEPARTURE_REMINDER'")
            .get(apkLogin.body.user.id, remTripId) as { c: number }
        ).c;
        expect(drvCount2).toBe(2);

        // Passenger confirms boarding -> reminders stop repeating even if 3 min pass
        const confirmBoard = await request(testApp)
          .post(`/api/trips/${remTripId}/confirm-boarding`)
          .set('Authorization', `Bearer ${freshEmp.body.token}`);
        expect(confirmBoard.status).toBe(200);
        db.prepare('UPDATE trip_requests SET last_reminder_sent_at = ? WHERE id = ?').run(new Date(Date.now() - 3 * 60_000).toISOString(), remTripId);
        await request(testApp).get('/api/notifications').set('Authorization', `Bearer ${freshEmp.body.token}`);
        const paxCountAfterBoard = (
          db
            .prepare("SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND related_entity_id = ? AND trigger_type = 'TRIP_10MIN_DEPARTURE_REMINDER'")
            .get(freshEmp.body.user.id, remTripId) as { c: number }
        ).c;
        expect(paxCountAfterBoard).toBe(2);

        // Pending Approval Reminder for FM (Stage 1) and HWS (Stage 2)
        const secondDriver = db.prepare('SELECT id FROM driver_profiles WHERE id != 1 ORDER BY id ASC LIMIT 1').get() as { id: number };
        const pendCreate = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${freshEmp.body.token}`)
          .send({
            vehicle_id: 2,
            purpose: 'Pending Approval Reminder Check',
            origin: 'HQ',
            destination: 'Kawasan EJIP',
            start_time: new Date(Date.now() + 35 * 60_000).toISOString(),
            end_time: new Date(Date.now() + 120 * 60_000).toISOString(),
            passenger_count: 1,
          });
        expect(pendCreate.status).toBe(201);
        const pendTripId = Number(pendCreate.body.tripId);

        await request(testApp).get('/api/notifications').set('Authorization', `Bearer ${freshFm.body.token}`);
        const fmAppRem = (
          db
            .prepare("SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND related_entity_id = ? AND trigger_type = 'PENDING_APPROVAL_REMINDER'")
            .get(freshFm.body.user.id, pendTripId) as { c: number }
        ).c;
        expect(fmAppRem).toBe(1);

        await request(testApp)
          .post(`/api/trips/${pendTripId}/decision`)
          .set('Authorization', `Bearer ${freshFm.body.token}`)
          .send({ decision: 'APPROVED', vehicle_id: 2, driver_profile_id: secondDriver.id, reason: 'FM Stage 1' });
        db.prepare('UPDATE trip_requests SET last_approval_reminder_at = NULL WHERE id = ?').run(pendTripId);
        await request(testApp).get('/api/notifications').set('Authorization', `Bearer ${freshHws.body.token}`);
        const hwsAppRem = (
          db
            .prepare("SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND related_entity_id = ? AND trigger_type = 'PENDING_APPROVAL_REMINDER'")
            .get(freshHws.body.user.id, pendTripId) as { c: number }
        ).c;
        expect(hwsAppRem).toBe(1);

        // A1 session-gated Web Push: active Employee receives push, >30-min idle Employee suppresses push, Driver keeps receiving
        await request(testApp)
          .post('/api/notifications/subscribe')
          .set('Authorization', `Bearer ${freshEmp.body.token}`)
          .send({
            endpoint: 'https://test-push.internal/emp-alex-active',
            keys: { p256dh: 'key-emp', auth: 'auth-emp' },
          });
        await request(testApp)
          .post('/api/notifications/subscribe')
          .set('Authorization', `Bearer ${apkLogin.body.token}`)
          .send({
            endpoint: 'https://test-push.internal/drv-budi-persistent',
            keys: { p256dh: 'key-drv', auth: 'auth-drv' },
          });

        const { sendUserNotification } = await import('../src/server/push.ts');
        const activePushNotifId = sendUserNotification(db, {
          userId: freshEmp.body.user.id,
          triggerType: 'TRIP_STARTED',
          title: 'Trip Started',
          body: 'Active session push test',
        });
        const activePushRow = db.prepare('SELECT delivery_status FROM notifications WHERE id = ?').get(activePushNotifId) as { delivery_status: string };
        expect(activePushRow.delivery_status).toBe('PUSH_AND_IN_APP_SENT');

        const freshEmpSk = hashSessionKey(String(freshEmp.body.token).split('.')[0]);
        // Still within 9-hour workday (8h30m idle) -> reminder push MUST still be delivered to user
        db.prepare('UPDATE sessions SET last_active_at = ? WHERE token = ?').run(Date.now() - (8 * 60 + 30) * 60_000, freshEmpSk);
        const workdayPushNotifId = sendUserNotification(db, {
          userId: freshEmp.body.user.id,
          triggerType: 'TRIP_10MIN_DEPARTURE_REMINDER',
          title: 'Car Departing in 10 Min',
          body: 'Workday reminder must be delivered during 9-hour session',
        });
        const workdayPushRow = db.prepare('SELECT delivery_status FROM notifications WHERE id = ?').get(workdayPushNotifId) as { delivery_status: string };
        expect(workdayPushRow.delivery_status).toBe('PUSH_AND_IN_APP_SENT');

        // Past 9-hour idle limit (9h05m idle) -> background push suppressed
        db.prepare('UPDATE sessions SET last_active_at = ? WHERE token = ?').run(Date.now() - (9 * 60 + 5) * 60_000, freshEmpSk);
        const idlePushNotifId = sendUserNotification(db, {
          userId: freshEmp.body.user.id,
          triggerType: 'TRIP_COMPLETED',
          title: 'Trip Completed',
          body: 'Idle session past 9 hours must suppress background push',
        });
        const idlePushRow = db.prepare('SELECT delivery_status FROM notifications WHERE id = ?').get(idlePushNotifId) as { delivery_status: string };
        expect(idlePushRow.delivery_status).toBe('IN_APP_STORED');

        const drvPersistentNotifId = sendUserNotification(db, {
          userId: apkLogin.body.user.id,
          triggerType: 'DRIVER_10MIN_DEPARTURE_REMINDER',
          title: 'Mobilize to Pickup',
          body: 'Driver stays signed in and receives background alerts',
        });
        const drvPersistentRow = db.prepare('SELECT delivery_status FROM notifications WHERE id = ?').get(drvPersistentNotifId) as { delivery_status: string };
        expect(drvPersistentRow.delivery_status).toBe('PUSH_AND_IN_APP_SENT');

        // 4f. Admin-only Notification Test Center (all notification kinds, RBAC enforcement, & content verification)
        const freshAdm = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
        expect(freshAdm.status).toBe(200);
        const catRes = await request(testApp)
          .get('/api/admin/notifications/test-catalog')
          .set('Authorization', `Bearer ${freshAdm.body.token}`);
        expect(catRes.status).toBe(200);
        expect(Array.isArray(catRes.body.presets)).toBe(true);
        expect(catRes.body.presets.length).toBeGreaterThanOrEqual(25);
        expect(catRes.body.presets.some((p: any) => p.preset === 'DISPATCH_ORDER_ASSIGNED' && p.tier === 'TIER_1_CONTINUOUS_ALARM')).toBe(true);
        expect(catRes.body.presets.some((p: any) => p.preset === 'DRIVER_10MIN_DEPARTURE_REMINDER' && p.tier === 'TIER_1_CONTINUOUS_ALARM')).toBe(true);
        expect(catRes.body.presets.some((p: any) => p.preset === 'TRIP_10MIN_DEPARTURE_REMINDER' && p.tier === 'TIER_1_CONTINUOUS_ALARM')).toBe(true);
        expect(catRes.body.presets.some((p: any) => p.preset === 'USER_REGISTRATION_PENDING' && p.tier === 'TIER_2_STANDARD_BANNER')).toBe(true);

        // Non-ADM roles MUST be blocked with 403
        for (const nonAdmTk of [freshFm.body.token, freshHws.body.token, apkLogin.body.token]) {
          const deniedCat = await request(testApp).get('/api/admin/notifications/test-catalog').set('Authorization', `Bearer ${nonAdmTk}`);
          expect(deniedCat.status).toBe(403);
          const deniedSend = await request(testApp)
            .post('/api/admin/notifications/test')
            .set('Authorization', `Bearer ${nonAdmTk}`)
            .send({ preset: 'DISPATCH_ORDER_ASSIGNED', delaySeconds: 0 });
          expect(deniedSend.status).toBe(403);
        }

        // ADM can fire both Tier 1 & Tier 2 presets and verify exact content stored
        for (const presetName of ['DISPATCH_ORDER_ASSIGNED', 'DRIVER_10MIN_DEPARTURE_REMINDER', 'TRIP_10MIN_DEPARTURE_REMINDER', 'USER_REGISTRATION_PENDING']) {
          const sendRes = await request(testApp)
            .post('/api/admin/notifications/test')
            .set('Authorization', `Bearer ${freshAdm.body.token}`)
            .send({ preset: presetName, delaySeconds: 0 });
          expect(sendRes.status).toBe(201);
          expect(sendRes.body.ok).toBe(true);
          expect(sendRes.body.triggerType).toBe(presetName);
          expect(sendRes.body.title).toBeTruthy();
          expect(sendRes.body.body).toBeTruthy();
          expect(sendRes.body.notification?.id).toBeTruthy();
        }
        const badPreset = await request(testApp)
          .post('/api/admin/notifications/test')
          .set('Authorization', `Bearer ${freshAdm.body.token}`)
          .send({ preset: 'NON_EXISTENT_PRESET', delaySeconds: 0 });
        expect(badPreset.status).toBe(400);

        // 5. Frontend hooks, separate App Settings menu, Admin Notification Test Center, continuous alarm invariants, & hygiene invariants
        const fs = await import('fs');
        const path = await import('path');
        const appTsx = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf-8');
        const fgsJava = fs.readFileSync(path.resolve(__dirname, '../android/app/src/main/java/com/galaxyfleet/app/FleetForegroundService.java'), 'utf-8');
        const notifHelperJava = fs.readFileSync(path.resolve(__dirname, '../android/app/src/main/java/com/galaxyfleet/app/NotificationHelper.java'), 'utf-8');
        const alarmSoundJava = fs.readFileSync(path.resolve(__dirname, '../android/app/src/main/java/com/galaxyfleet/app/AlarmSoundPlayer.java'), 'utf-8');
        const mainActivityJava = fs.readFileSync(path.resolve(__dirname, '../android/app/src/main/java/com/galaxyfleet/app/MainActivity.java'), 'utf-8');
        const serverAppTs = fs.readFileSync(path.resolve(__dirname, '../src/server/app.ts'), 'utf-8');

        expect(appTsx).toContain('GalaxyFleetNative');
        expect(appTsx).toContain('id="btn-download-android-apk"');
        expect(appTsx).toContain('latestApkMeta.downloadUrl');
        expect(appTsx).toContain('id="app-settings-modal"');
        expect(appTsx).toContain('id="profile-open-settings-btn"');
        expect(appTsx).toContain('id="profile-modal-open-settings-btn"');
        expect(appTsx).toContain('id="admin-notification-tester-modal"');
        expect(appTsx).toContain('id="admin-open-notif-tester-btn"');
        expect(appTsx).toContain('id="admin-open-notif-tester-settings-btn"');
        expect(appTsx).toContain('id="btn-silence-active-alarm"');
        expect(appTsx).not.toContain('id="btn-test-native-alarm"');
        expect(appTsx).not.toContain('id="btn-check-native-update"');
        expect(appTsx).not.toContain('Battery Optimization Settings');
        expect(appTsx).not.toContain('No worries, your booking is our priority');
        expect(appTsx.match(/[\u2600-\u26FF\u{1F300}-\u{1FAFF}]/gu) || []).toHaveLength(0);
        expect(appTsx.match(/#(10b981|059669|22c55e|16a34a|4ade80|34d399|047857|15803d)/gi) || []).toHaveLength(0);
        expect(serverAppTs.match(/[\u2600-\u26FF\u{1F300}-\u{1FAFF}]/gu) || []).toHaveLength(0);
        expect(fgsJava).toContain('isTier1FullScreenAlarm');
        expect(fgsJava).toContain('rem.optLong("trip_id", rem.optLong("tripId"');
        expect(fgsJava).not.toContain('return "rem:" + relatedEntityId;');
        expect(notifHelperJava).toContain('localizeTitle');
        expect(notifHelperJava).toContain('AlarmSoundPlayer.startUrgentAlarm(ctx, true)');
        expect(notifHelperJava).toContain('builder.setDeleteIntent(stopPi)');
        expect(alarmSoundJava).toContain('USAGE_NOTIFICATION');
        expect(alarmSoundJava).not.toContain('25_000L');
        expect(mainActivityJava).toContain('stopActiveAlarmAndOverlay()');
        expect(mainActivityJava).toContain('public boolean isAlarmRinging()');
        expect(mainActivityJava).toContain('notifyWebViewAlarmSilenced()');
        expect(mainActivityJava).toContain('StopAlarmReceiver.ACTION_ALARM_SILENCED');
        const stopAlarmJava = fs.readFileSync(path.resolve(__dirname, '../android/app/src/main/java/com/galaxyfleet/app/StopAlarmReceiver.java'), 'utf-8');
        const incomingAlertJava = fs.readFileSync(path.resolve(__dirname, '../android/app/src/main/java/com/galaxyfleet/app/IncomingAlertActivity.java'), 'utf-8');
        expect(stopAlarmJava).toContain('ACTION_ALARM_SILENCED');
        expect(incomingAlertJava).toContain('StopAlarmReceiver.ACTION_ALARM_SILENCED');
        expect(appTsx).toContain("window.addEventListener('gf:alarm-silenced'");
        expect(appTsx).toContain('isAlarmRinging');
        expect(appTsx).toContain('resolveCanonicalCorporatePoiCoords(rawTargetLabel)');
        expect(appTsx).not.toContain("lblLow.includes('samsung') && (lblLow.includes('sein')");

        // 6. v1.6.1 Samsung 4-building disambiguation (SEIN-P Jababeka, SEIN-S Jakarta, SRIN Jakarta, SDS Jakarta)
        const { searchIndonesianPois } = await import('../src/server/indonesian-pois.ts');
        const { resolveCanonicalCorporatePoiCoords } = await import('../src/utils/corporatePois.ts');

        const seinS = resolveCanonicalCorporatePoiCoords('PT Samsung Electronics Indonesia Sales (SEIN-S)');
        expect(seinS).toBeTruthy();
        expect(seinS!.tag).toBe('SEIN-S');
        expect(seinS!.lat).toBeCloseTo(-6.210764, 5);
        expect(seinS!.lon).toBeCloseTo(106.817327, 5);

        const seinSAlt = resolveCanonicalCorporatePoiCoords('Samsung Electronics Indonesia Sales (SEIN-S) Jakarta');
        expect(seinSAlt?.tag).toBe('SEIN-S');
        expect(seinSAlt?.lat).toBeCloseTo(-6.210764, 5);

        const seinP = resolveCanonicalCorporatePoiCoords('Samsung Electronics Indonesia Factory (SEIN-P)');
        expect(seinP?.tag).toBe('SEIN-P');
        expect(seinP?.lat).toBeCloseTo(-6.288812, 5);
        expect(seinP?.lon).toBeCloseTo(107.134738, 5);

        const seinPJababeka = resolveCanonicalCorporatePoiCoords('Samsung Electronics Indonesia Factory (SEIN-P Jababeka)');
        expect(seinPJababeka?.tag).toBe('SEIN-P');
        expect(seinPJababeka?.lat).toBeCloseTo(-6.288812, 5);

        const srin = resolveCanonicalCorporatePoiCoords('PT Samsung Research Indonesia (SRIN)');
        expect(srin?.tag).toBe('SRIN');
        expect(srin?.lat).toBeCloseTo(-6.217587, 5);
        expect(srin?.lon).toBeCloseTo(106.813037, 5);

        const srinAlt = resolveCanonicalCorporatePoiCoords('Samsung Research Indonesia (SRIN Jakarta)');
        expect(srinAlt?.tag).toBe('SRIN');

        const sds = resolveCanonicalCorporatePoiCoords('Samsung SDS Indonesia');
        expect(sds?.tag).toBe('SDS');
        expect(sds?.lat).toBeCloseTo(-6.217587, 5);
        expect(sds?.lon).toBeCloseTo(106.813037, 5);

        const sdsAlt = resolveCanonicalCorporatePoiCoords('Samsung SDS Indonesia (SDS Jakarta)');
        expect(sdsAlt?.tag).toBe('SDS');

        // Confirm ShinHeung I (Lippo) vs II (Jurong) remain cleanly separated
        expect(resolveCanonicalCorporatePoiCoords('PT ShinHeung Indonesia I (Lippo)')?.tag).toBe('Lippo');
        expect(resolveCanonicalCorporatePoiCoords('PT ShinHeung Indonesia II (Jurong)')?.tag).toBe('Jurong');

        // Server POI search & /api/geocode/search must rank each Samsung building #1 with exact coordinates
        const poiSeinS = searchIndonesianPois('SEIN-S');
        expect(poiSeinS[0]?.name).toContain('SEIN-S');
        expect(poiSeinS[0]?.lat).toBeCloseTo(-6.210764, 5);

        const poiSeinP = searchIndonesianPois('SEIN-P');
        expect(poiSeinP[0]?.name).toContain('SEIN-P');
        expect(poiSeinP[0]?.lat).toBeCloseTo(-6.288812, 5);

        const poiSrin = searchIndonesianPois('SRIN Jakarta');
        expect(poiSrin[0]?.name).toContain('SRIN');
        expect(poiSrin[0]?.lat).toBeCloseTo(-6.217587, 5);

        const poiSds = searchIndonesianPois('Samsung SDS Jakarta');
        expect(poiSds[0]?.name).toContain('SDS');
        expect(poiSds[0]?.lat).toBeCloseTo(-6.217587, 5);

        const geoSeinS = await request(testApp)
          .get('/api/geocode/search?q=SEIN-S')
          .set('Authorization', `Bearer ${freshAdm.body.token}`);
        expect(geoSeinS.status).toBe(200);
        expect(geoSeinS.body.results[0]?.name).toContain('SEIN-S');
        expect(Number(geoSeinS.body.results[0]?.lat)).toBeCloseTo(-6.210764, 4);
      }, 30000);
    });

    describe('Report Data Reset (REPORTS_ONLY / FACTORY_RESET) & 1-Page A4 Parking/Toll Receipt Summary PDF', () => {
      it('resets report approvals, audit logs, and expenses cleanly while preserving vehicles/drivers in REPORTS_ONLY mode, and generates 1-page A4 Parking & Toll summary grouped per category, per driver, and per trip', async () => {
        resetDbForTesting(':memory:');
        const testApp = createApp();
        const db = getDb();

        const admRes = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
        const drvRes = await request(testApp).post('/api/auth/login').send({ group_username: 'drv_budi', password: 'Driver@123' });
        const empRes = await request(testApp).post('/api/auth/login').send({ group_username: 'emp_alex', password: 'Emp@123' });
        expect(admRes.status).toBe(200);
        expect(drvRes.status).toBe(200);
        expect(empRes.status).toBe(200);

        const admTok = admRes.body.token;
        const drvTok = drvRes.body.token;
        const empTok = empRes.body.token;

        // 1. Create a trip + Parking & Toll receipts + report approval entry
        const startIso = new Date(Date.now() + 2 * 3600_000).toISOString();
        const endIso = new Date(Date.now() + 4 * 3600_000).toISOString();
        const tripRes = await request(testApp)
          .post('/api/trips')
          .set('Authorization', `Bearer ${empTok}`)
          .send({
            vehicle_id: 1,
            purpose: 'SEIN-P to SEIN-S Sales Review',
            origin: 'Samsung Electronics Indonesia Factory (SEIN-P)',
            destination: 'PT Samsung Electronics Indonesia Sales (SEIN-S)',
            start_time: startIso,
            end_time: endIso,
            passenger_count: 1,
          });
        expect(tripRes.status).toBe(201);
        const tripId = Number(tripRes.body.tripId);

        const dummyImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        const tollExp = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvTok}`)
          .send({
            vehicle_id: 1,
            trip_request_id: tripId,
            category: 'Toll',
            amount: 18000,
            description: 'Tol Cikarang Utama - Semanggi',
            receipt_data_url: dummyImg,
            receipt_filename: 'tol_cikarang.png',
          });
        expect(tollExp.status).toBe(201);

        const parkExp = await request(testApp)
          .post('/api/expenses')
          .set('Authorization', `Bearer ${drvTok}`)
          .send({
            vehicle_id: 1,
            trip_request_id: tripId,
            category: 'Parking',
            amount: 12000,
            description: 'Parkir SEIN-S Mas Mansyur',
            receipt_data_url: dummyImg,
            receipt_filename: 'parkir_seins.png',
          });
        expect(parkExp.status).toBe(201);

        // Trigger periodic report_approvals population
        const repBefore = await request(testApp).get('/api/reports/approvals').set('Authorization', `Bearer ${admTok}`);
        expect(repBefore.status).toBe(200);
        expect(repBefore.body.approvals.length).toBeGreaterThan(0);

        // 2. Verify GET /api/reports/receipts-pdf JSON summary (per category, per driver, per trip, money used)
        const jsonPdf = await request(testApp)
          .get(`/api/reports/receipts-pdf?category=PARKING_TOLL&trip_id=${tripId}&format=json`)
          .set('Authorization', `Bearer ${admTok}`);
        expect(jsonPdf.status).toBe(200);
        expect(jsonPdf.body.count).toBe(2);
        expect(jsonPdf.body.grand_total_idr).toBe(30000);
        expect(jsonPdf.body.summary_by_category.map((c: any) => c.category)).toEqual(['Parking', 'Toll']);
        expect(jsonPdf.body.summary_by_driver.length).toBe(1);
        expect(jsonPdf.body.summary_by_driver[0].total_amount).toBe(30000);
        expect(jsonPdf.body.summary_by_trip.length).toBe(1);
        expect(jsonPdf.body.summary_by_trip[0].trip_id).toBe(tripId);
        expect(jsonPdf.body.summary_by_trip[0].total_amount).toBe(30000);

        // Verify HTML 1-Page A4 output matches the reference layout
        const htmlPdf = await request(testApp)
          .get(`/api/reports/receipts-pdf?category=PARKING_TOLL&trip_id=${tripId}&format=html`)
          .set('Authorization', `Bearer ${admTok}`);
        expect(htmlPdf.status).toBe(200);
        expect(htmlPdf.headers['content-type']).toContain('text/html');
        expect(htmlPdf.text).toContain('@page { size: A4 portrait;');
        expect(htmlPdf.text).toContain('PT Samsung Electronics Indonesia');
        expect(htmlPdf.text).toContain('Struk Digital Transaksi Parkir &amp; Tol');
        expect(htmlPdf.text).toContain('Total Transaksi : Rp. 30.000');
        expect(htmlPdf.text).toContain('Total Dana Terpakai (Used) : Rp. 30.000');
        expect(htmlPdf.text).toContain('Dana Terpakai per Driver:');
        expect(htmlPdf.text).toContain('Per Trip:');

        // 3. Execute REPORTS_ONLY reset -> wipes report_approvals, expenses, trips, audit_events while keeping vehicles & drivers
        const vehCountBefore = (db.prepare('SELECT COUNT(*) as c FROM vehicles').get() as { c: number }).c;
        const drvCountBefore = (db.prepare('SELECT COUNT(*) as c FROM driver_profiles').get() as { c: number }).c;
        const vehOdoBefore = (db.prepare('SELECT current_odometer FROM vehicles WHERE id = 1').get() as { current_odometer: number }).current_odometer;

        const resetRepRes = await request(testApp)
          .post('/api/admin/system/reset-data')
          .set('Authorization', `Bearer ${admTok}`)
          .send({ mode: 'REPORTS_ONLY', confirmation_code: 'RESET' });
        expect(resetRepRes.status).toBe(200);
        expect(resetRepRes.body.success).toBe(true);
        expect(resetRepRes.body.mode).toBe('REPORTS_ONLY');

        expect((db.prepare('SELECT COUNT(*) as c FROM report_approvals').get() as { c: number }).c).toBe(0);
        expect((db.prepare('SELECT COUNT(*) as c FROM expenses').get() as { c: number }).c).toBe(0);
        expect((db.prepare('SELECT COUNT(*) as c FROM trip_requests').get() as { c: number }).c).toBe(0);
        expect((db.prepare('SELECT COUNT(*) as c FROM audit_events').get() as { c: number }).c).toBe(1);
        expect((db.prepare('SELECT COUNT(*) as c FROM vehicles').get() as { c: number }).c).toBe(vehCountBefore);
        expect((db.prepare('SELECT COUNT(*) as c FROM driver_profiles').get() as { c: number }).c).toBe(drvCountBefore);
        expect((db.prepare('SELECT current_odometer FROM vehicles WHERE id = 1').get() as { current_odometer: number }).current_odometer).toBe(vehOdoBefore);
        expect((db.prepare('SELECT petty_cash_balance FROM driver_profiles WHERE id = 1').get() as { petty_cash_balance: number }).petty_cash_balance).toBe(2500000);

        // Verify immutable audit trigger was cleanly restored after reset
        expect(() => db.prepare('DELETE FROM audit_events').run()).toThrow(/immutable/i);

        // 4. Verify FACTORY_RESET also clears report_approvals & old audit_events
        const factoryRes = await request(testApp)
          .post('/api/admin/system/reset-data')
          .set('Authorization', `Bearer ${admTok}`)
          .send({ mode: 'FACTORY_RESET', confirmation_code: 'RESET' });
        expect(factoryRes.status).toBe(200);
        expect((db.prepare('SELECT COUNT(*) as c FROM report_approvals').get() as { c: number }).c).toBe(0);
        expect((db.prepare('SELECT COUNT(*) as c FROM audit_events').get() as { c: number }).c).toBe(1);
        expect((db.prepare('SELECT COUNT(*) as c FROM vehicles').get() as { c: number }).c).toBe(0);
      }, 30000);
    });

    describe('Report Print PDF & Close Buttons + Empty-Data Report Generation (v1.6.2)', () => {
      it('generates valid HTML & binary PDF reports even when database is completely empty (0 vehicles, 0 trips, 0 expenses), with clickable Print & Close controls', async () => {
        resetDbForTesting(':memory:');
        const testApp = createApp();
        const admRes = await request(testApp).post('/api/auth/login').send({ group_username: 'admin', password: 'Admin@123' });
        expect(admRes.status).toBe(200);
        const admTok = admRes.body.token;

        // Ensure DB is empty (0 vehicles, 0 trips, 0 expenses, 0 report approvals)
        const resetRes = await request(testApp)
          .post('/api/admin/system/reset-data')
          .set('Authorization', `Bearer ${admTok}`)
          .send({ mode: 'FACTORY_RESET', confirmation_code: 'RESET' });
        expect(resetRes.status).toBe(200);

        // 1. Executive Report HTML when empty -> 200, clickable Print + Close buttons (no inline onclick), zeroed KPIs
        const execHtml = await request(testApp)
          .get('/api/reports/executive-pdf?format=html')
          .set('Authorization', `Bearer ${admTok}`);
        expect(execHtml.status).toBe(200);
        expect(execHtml.headers['content-type']).toContain('text/html');
        expect(execHtml.text).toContain('data-gf-action="print"');
        expect(execHtml.text).toContain('data-gf-action="close"');
        expect(execHtml.text).not.toContain('onclick="window.');
        expect(execHtml.text).toContain('0 Trips');
        expect(execHtml.text).toContain('No vehicles registered yet.');

        // 2. Executive Report binary PDF when empty (even if Accept includes text/html!)
        const execPdf = await request(testApp)
          .get('/api/reports/executive-pdf?format=pdf')
          .set('Authorization', `Bearer ${admTok}`)
          .set('Accept', 'text/html,application/pdf,*/*')
          .buffer(true)
          .parse((res, cb) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => cb(null, Buffer.concat(chunks)));
          });
        expect(execPdf.status).toBe(200);
        expect(execPdf.headers['content-type']).toContain('application/pdf');
        const execPdfStr = (execPdf.body as Buffer).toString('latin1');
        expect(execPdfStr.startsWith('%PDF-1.4')).toBe(true);
        expect(execPdfStr).toContain('xref');
        expect(execPdfStr).toContain('%%EOF');
        expect(execPdfStr).toContain('0 trips');

        // 3. 1-Page A4 Parking & Toll Receipt HTML when empty -> 200, clickable Print + Close buttons, Rp. 0 & 0 Struk
        const recHtml = await request(testApp)
          .get('/api/reports/receipts-pdf?category=PARKING_TOLL&format=html')
          .set('Authorization', `Bearer ${admTok}`);
        expect(recHtml.status).toBe(200);
        expect(recHtml.headers['content-type']).toContain('text/html');
        expect(recHtml.text).toContain('data-gf-action="print"');
        expect(recHtml.text).toContain('data-gf-action="close"');
        expect(recHtml.text).not.toContain('onclick="window.');
        expect(recHtml.text).toContain('Total Transaksi : Rp. 0');
        expect(recHtml.text).toContain('0 Struk');

        // 4. 1-Page A4 Parking & Toll Receipt binary PDF when empty -> valid PDF-1.4
        const recPdf = await request(testApp)
          .get('/api/reports/receipts-pdf?category=PARKING_TOLL&format=pdf')
          .set('Authorization', `Bearer ${admTok}`)
          .buffer(true)
          .parse((res, cb) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => cb(null, Buffer.concat(chunks)));
          });
        expect(recPdf.status).toBe(200);
        expect(recPdf.headers['content-type']).toContain('application/pdf');
        const recPdfStr = (recPdf.body as Buffer).toString('latin1');
        expect(recPdfStr.startsWith('%PDF-1.4')).toBe(true);
        expect(recPdfStr).toContain('xref');
        expect(recPdfStr).toContain('%%EOF');
        expect(recPdfStr).toContain('Total Transaksi : Rp. 0');

        // 5. Verify UI & Android native print bridge wiring
        const fs = await import('node:fs');
        const path = await import('node:path');
        const appSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'App.tsx'), 'utf8');
        expect(appSrc).not.toContain("adminModule === 'ANALYTICS_REPORT' && usageAnalytics");
        expect(appSrc).not.toContain('showExecutiveReportModal && usageAnalytics');
        expect(appSrc).toContain('<ReportPreviewHost />');
        expect(appSrc).toContain('id="btn-exec-modal-print"');
        expect(appSrc).toContain('id="btn-exec-modal-download"');
        expect(appSrc).toContain('id="btn-exec-modal-close"');
        expect(appSrc).toContain('id="btn-report-approval-print"');
        expect(appSrc).toContain('id="btn-report-approval-close"');

        const modalSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'ReportPreviewModal.tsx'), 'utf8');
        expect(modalSrc).toContain('id="btn-report-preview-print"');
        expect(modalSrc).toContain('id="btn-report-preview-download"');
        expect(modalSrc).toContain('id="btn-report-preview-close"');
        expect(modalSrc).toContain('nb.printHtml');
        expect(modalSrc).toContain('nb.saveBase64File');

        const sheetSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'ReceiptReportSheet.tsx'), 'utf8');
        expect(sheetSrc).toContain('id="btn-print-receipt-report"');
        expect(sheetSrc).toContain('id="btn-download-receipt-pdf"');
        expect(sheetSrc).not.toContain('filteredExpenses.length === 0');

        const javaSrc = fs.readFileSync(
          path.join(process.cwd(), 'android', 'app', 'src', 'main', 'java', 'com', 'galaxyfleet', 'app', 'MainActivity.java'),
          'utf8'
        );
        expect(javaSrc).toContain('public void printHtml(String html, String jobName)');
        expect(javaSrc).toContain('PrintManager');
        expect(javaSrc).toContain('MediaSize.ISO_A4');
        expect(javaSrc).toContain('public boolean saveBase64File(String base64, String fileName, String mimeType)');
      }, 30000);
    });

    describe('Passenger Pickup Road Route & Driver Active Route Visibility', () => {
      it('routes Driver GPS -> Pickup when APPROVED (including same origin/dest) and Driver GPS -> Destination when IN_PROGRESS, and uses street-level road geometry for Passenger pickup instead of a straight line', async () => {
        const { computeDriverActiveLeg, fetchBestRoadRoute, haversineMeters } = await import('../src/utils/roadRouting.ts');

        const driverNearGrandZuri = { lat: -6.2925, lon: 107.1635 };
        const seinP = { lat: -6.287549, lon: 107.1356063 };
        const seinS = { lat: -6.22728, lon: 106.80816 };

        expect(haversineMeters(driverNearGrandZuri, seinP)).toBeGreaterThan(2500);

        // 1. Driver APPROVED (before pickup) with same origin & dest (exact bug report screenshot scenario) -> MUST route Driver GPS -> SEIN-P Pickup
        const legSameDest = computeDriverActiveLeg({
          tripInProgress: false,
          driverGps: driverNearGrandZuri,
          pickupCoords: seinP,
          destCoords: seinP,
          pickupLabel: 'Samsung Electronics Indonesia Factory (SEIN-P)',
          destLabel: 'Samsung Electronics Indonesia Factory (SEIN-P)',
        });
        expect(legSameDest).not.toBeNull();
        expect(legSameDest?.phase).toBe('PICKUP');
        expect(legSameDest?.from).toEqual(driverNearGrandZuri);
        expect(legSameDest?.to).toEqual(seinP);
        expect(legSameDest?.targetMode).toBe('PICKUP');

        // 2. Driver APPROVED (before pickup) with SEIN-P -> SEIN-S -> MUST route Driver GPS -> SEIN-P Pickup first
        const legPickupFirst = computeDriverActiveLeg({
          tripInProgress: false,
          driverGps: driverNearGrandZuri,
          pickupCoords: seinP,
          destCoords: seinS,
          pickupLabel: 'Samsung Electronics Indonesia Factory (SEIN-P)',
          destLabel: 'Samsung Electronics Indonesia Sales (SEIN-S)',
        });
        expect(legPickupFirst?.phase).toBe('PICKUP');
        expect(legPickupFirst?.from).toEqual(driverNearGrandZuri);
        expect(legPickupFirst?.to).toEqual(seinP);
        expect(legPickupFirst?.targetMode).toBe('PICKUP');

        // 3. Driver IN_PROGRESS (after pickup) -> MUST route Driver GPS -> SEIN-S Destination
        const legInTrip = computeDriverActiveLeg({
          tripInProgress: true,
          driverGps: seinP,
          pickupCoords: seinP,
          destCoords: seinS,
          pickupLabel: 'Samsung Electronics Indonesia Factory (SEIN-P)',
          destLabel: 'Samsung Electronics Indonesia Sales (SEIN-S)',
        });
        expect(legInTrip?.phase).toBe('DESTINATION');
        expect(legInTrip?.from).toEqual(seinP);
        expect(legInTrip?.to).toEqual(seinS);
        expect(legInTrip?.targetMode).toBe('DESTINATION');

        // 4. Driver APPROVED with no GPS yet -> falls back cleanly to Pickup -> Destination
        const legNoGps = computeDriverActiveLeg({
          tripInProgress: false,
          driverGps: null,
          pickupCoords: seinP,
          destCoords: seinS,
          pickupLabel: 'SEIN-P',
          destLabel: 'SEIN-S',
        });
        expect(legNoGps?.phase).toBe('TRIP');
        expect(legNoGps?.from).toEqual(seinP);
        expect(legNoGps?.to).toEqual(seinS);

        // 5. fetchBestRoadRoute prefers street-level road geometry from /api/route when available
        const roadGeom: Array<[number, number]> = [
          [-6.2925, 107.1635],
          [-6.2912, 107.157],
          [-6.2889, 107.1495],
          [-6.2879, 107.141],
          [-6.287549, 107.1356063],
        ];
        const fetched = await fetchBestRoadRoute(driverNearGrandZuri, seinP, async () => ({
          distanceKm: 4.1,
          durationMin: 15,
          etaIso: new Date(Date.now() + 15 * 60_000).toISOString(),
          etaText: '21:41',
          geometry: roadGeom,
          source: 'osrm',
        }));
        expect(fetched).not.toBeNull();
        expect(fetched?.source).toBe('osrm');
        expect(fetched?.distanceKm).toBe(4.1);
        expect(fetched?.geometry).toHaveLength(5);

        // 6. Verify MapView & App wiring: no hardcoded straight-line [liveCarPoint, effOrigin] polyline remains
        const fs = await import('node:fs');
        const path = await import('node:path');
        const mapSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'MapView.tsx'), 'utf8');
        expect(mapSrc).not.toContain('L.polyline([liveCarPoint, effOrigin]');
        expect(mapSrc).toContain('driverToPickupGeometry');
        expect(mapSrc).toContain('driverRoutePhase');
        expect(mapSrc).toContain('drawRoadPolyline(approachRoadPoints');

        const appSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'App.tsx'), 'utf8');
        expect(appSrc).toContain('computeDriverActiveLeg(');
        expect(appSrc).toContain('fetchBestRoadRoute(');
        expect(appSrc).toContain('driverToPickupGeometry={');
        expect(appSrc).toContain('driverRoutePhase={');
      }, 15000);
    });
  });
});




