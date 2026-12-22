import { useEffect, useState } from 'react';

export type SupportedLang = 'en' | 'id' | 'ko';

export interface LanguageOption {
  code: SupportedLang;
  short: string;
  label: string;
}

export const SUPPORTED_LANGUAGES: LanguageOption[] = [
  { code: 'en', short: 'EN', label: 'English' },
  { code: 'id', short: 'ID', label: 'Indonesia' },
  { code: 'ko', short: 'KO', label: '한국어' },
];

export interface TranslationItem {
  en: string;
  id: string;
  ko: string;
}

/**
 * Enterprise Translation Dictionary
 * Tridirectional mappings between English, Indonesian, and Korean
 */
export const TRANSLATION_ITEMS: TranslationItem[] = [
  // Navigation & Shell
  { en: 'Home', id: 'Beranda', ko: '홈' },
  { en: 'Activity', id: 'Aktivitas', ko: '활동' },
  { en: 'Inbox', id: 'Kotak Masuk', ko: '수신함' },
  { en: 'Profile', id: 'Profil', ko: '프로필' },
  { en: 'Dispatch', id: 'Disposisi', ko: '배차' },
  { en: 'Admin', id: 'Admin', ko: '관리자' },
  { en: 'Sign Out', id: 'Keluar', ko: '로그아웃' },
  { en: 'Sign In', id: 'Masuk', ko: '로그인' },
  { en: 'Main application tabs', id: 'Tab navigasi utama', ko: '주요 탭' },
  { en: 'Admin Console', id: 'Konsol Admin', ko: '관리자 콘솔' },
  { en: 'Operational Vehicles', id: 'Kendaraan Operasional', ko: '운행 차량' },
  { en: 'Groups', id: 'Grup', ko: '그룹' },
  { en: 'Currency: IDR (Rp)', id: 'Mata Uang: IDR (Rp)', ko: '통화: IDR (Rp)' },
  { en: 'My Account Profile & Change Password', id: 'Profil Akun Saya & Ganti Kata Sandi', ko: '내 계정 프로필 및 비밀번호 변경' },
  { en: 'My Profile & Change Password', id: 'Profil Saya & Ganti Kata Sandi', ko: '내 프로필 및 비밀번호 변경' },
  { en: 'Appearance', id: 'Tampilan', ko: '화면 테마' },
  // Display Mode (Mobile ⇄ Web appearance)
  { en: 'Display Mode', id: 'Mode Tampilan', ko: '화면 모드' },
  { en: 'Mobile', id: 'Seluler', ko: '모바일' },
  { en: 'Web', id: 'Web', ko: '웹' },
  { en: 'Mobile View', id: 'Tampilan Seluler', ko: '모바일 보기' },
  { en: 'Web View', id: 'Tampilan Web', ko: '웹 보기' },
  { en: 'Switch to Web View', id: 'Beralih ke Tampilan Web', ko: '웹 보기로 전환' },
  { en: 'Switch to Mobile View', id: 'Beralih ke Tampilan Seluler', ko: '모바일 보기로 전환' },
  { en: 'Mobile View keeps a compact phone layout; Web View shows the full desktop layout.', id: 'Tampilan Seluler menjaga tata letak ponsel yang ringkas; Tampilan Web menampilkan tata letak desktop lengkap.', ko: '모바일 보기는 간결한 휴대폰 레이아웃을, 웹 보기는 전체 데스크톱 레이아웃을 표시합니다.' },
  { en: 'Auto', id: 'Otomatis', ko: '자동' },
  { en: 'Light', id: 'Terang', ko: '라이트' },
  { en: 'Dark', id: 'Gelap', ko: '다크' },
  { en: 'Language', id: 'Bahasa', ko: '언어' },
  { en: 'Language (Google Translate)', id: 'Bahasa', ko: '언어' },
  { en: 'Internal Fleet Management System', id: 'Sistem Manajemen Armada Internal', ko: '사내 차량 관제 시스템' },

  // Map Controls & Overlays
  { en: 'Streets', id: 'Jalan', ko: '일반지도' },
  { en: 'Satellite', id: 'Satelit', ko: '위성' },
  { en: 'Terrain', id: 'Topografi', ko: '지형' },
  { en: 'Locate Me', id: 'Lokasi Saya', ko: '내 위치' },
  { en: 'Detect & center on my location', id: 'Deteksi & pusatkan lokasi saya', ko: '내 위치 감지 및 중앙 이동' },
  { en: 'Detecting GPS location...', id: 'Mendeteksi lokasi GPS...', ko: 'GPS 위치 감지 중...' },
  { en: 'Go back', id: 'Kembali', ko: '뒤로가기' },
  { en: 'Cars Live', id: 'Mobil Aktif', ko: '차량 운행중' },
  { en: 'Users', id: 'Pengguna', ko: '사용자' },
  { en: 'Driver assigned', id: 'Driver ditugaskan', ko: '기사 배정됨' },
  { en: 'min ride', id: 'menit perjalanan', ko: '분 소요' },
  { en: 'Operations & Booking', id: 'Operasional & Pemesanan', ko: '운행 및 예약' },
  { en: 'Collapse to Map', id: 'Tutup ke Peta', ko: '지도로 접기' },
  { en: 'Open Fleet & Booking', id: 'Buka Armada & Pemesanan', ko: '차량 및 예약 열기' },
  { en: 'Click to view forms & schedule', id: 'Klik untuk melihat formulir & jadwal', ko: '양식 및 일정 보기' },
  { en: 'Expand booking and operational container', id: 'Buka panel pemesanan & operasional', ko: '예약 및 운행 패널 열기' },

  // Booking & Ride Form
  { en: 'Where to?', id: 'Mau ke mana?', ko: '어디로 가시나요?' },
  { en: 'Book a Ride', id: 'Pesan Kendaraan', ko: '차량 예약' },
  { en: 'Request Fleet Ride', id: 'Ajukan Perjalanan Armada', ko: '차량 배차 요청' },
  { en: 'Current pickup point', id: 'Titik jemput saat ini', ko: '현재 출발지' },
  { en: 'Pickup Location', id: 'Lokasi Penjemputan', ko: '출발지' },
  { en: 'Destination', id: 'Tujuan', ko: '도착지' },
  { en: 'Enter pickup location...', id: 'Masukkan lokasi penjemputan...', ko: '출발지를 입력하세요...' },
  { en: 'Enter destination...', id: 'Masukkan lokasi tujuan...', ko: '도착지를 입력하세요...' },
  { en: 'Search destination or plant...', id: 'Cari tujuan atau plant...', ko: '목적지 또는 공장 검색...' },
  { en: 'Pin on Map', id: 'Tandai di Peta', ko: '지도에서 선택' },
  { en: 'Search location...', id: 'Cari lokasi...', ko: '위치 검색...' },
  { en: 'Add', id: 'Tambah', ko: '추가' },
  { en: 'Add destination', id: 'Tambah tujuan', ko: '목적지 추가' },
  { en: 'Add trip destination', id: 'Tambah tujuan perjalanan', ko: '운행 목적지 추가' },
  { en: 'Can only schedule for 1 destination', id: 'Hanya bisa jadwalkan 1 tujuan', ko: '예약은 1개 목적지만 가능합니다' },
  { en: 'Quick Shortcuts', id: 'Pintasan Cepat', ko: '빠른 바로가기' },
  { en: 'Recent Destinations', id: 'Tujuan Terakhir', ko: '최근 목적지' },
  { en: 'Popular Destinations', id: 'Tujuan Populer', ko: '자주 가는 목적지' },
  { en: 'Use typed address:', id: 'Gunakan alamat yang diketik:', ko: '입력한 주소 사용:' },
  { en: 'Choose on map', id: 'Pilih di peta', ko: '지도에서 선택' },
  { en: 'Confirm pickup point', id: 'Konfirmasi titik jemput', ko: '픽업 위치 확인' },
  { en: 'Confirm location', id: 'Konfirmasi lokasi', ko: '위치 확인' },

  // Scheduling Bar & Triggers
  { en: 'Book Now', id: 'Pesan Sekarang', ko: '지금 예약' },
  { en: 'Ready to depart immediately or tap schedule button for advance reservation', id: 'Siap jalan segera atau tap tombol jadwal untuk reservasi', ko: '즉시 출발 가능 또는 예약 버튼을 눌러 사전 예약' },
  { en: 'Set Schedule', id: 'Atur Jadwal', ko: '일정 설정' },
  { en: 'Set Trip Schedule', id: 'Atur Jadwal Perjalanan', ko: '운행 일정 설정' },
  { en: 'Change Trip Schedule', id: 'Ubah Jadwal Perjalanan', ko: '운행 일정 변경' },
  { en: 'Departure Schedule', id: 'Jadwal Keberangkatan', ko: '출발 일정' },
  { en: 'Change', id: 'Ubah', ko: '변경' },
  { en: 'Remove', id: 'Hapus', ko: '삭제' },
  { en: 'Remove schedule and return to instant booking', id: 'Hapus Jadwal dan kembali ke Pesan Langsung', ko: '일정을 취소하고 즉시 예약으로 전환' },
  { en: 'Schedule cancelled. Returned to instant booking mode.', id: 'Jadwal dibatalkan. Kembali ke mode pesan langsung.', ko: '예약이 취소되었습니다. 즉시 예약 모드로 전환됩니다.' },
  { en: 'Schedule set successfully:', id: 'Jadwal berhasil diatur:', ko: '일정이 설정되었습니다:' },
  { en: 'Continue to Vehicle', id: 'Lanjut Pilih Kendaraan', ko: '차량 선택으로 이동' },

  // Gojek Wheel Picker Sheet
  { en: 'No worries, your booking is our priority', id: 'Gak perlu cemas, booking-mu jadi prioritas', ko: '안심하세요, 예약이 최우선 처리됩니다' },
  { en: 'When do you want to leave?', id: 'Kapan mau berangkat?', ko: '언제 출발하시나요?' },
  { en: 'Today', id: 'Hari ini', ko: '오늘' },
  { en: 'Tomorrow', id: 'Besok', ko: '내일' },
  { en: 'Select date', id: 'Pilih tanggal', ko: '날짜 선택' },
  { en: 'Pickup time estimate', id: 'Estimasi waktu jemput', ko: '예상 픽업 시간' },
  { en: 'Pickup time drum wheel picker', id: 'Pemilih waktu penjemputan drum wheel', ko: '픽업 시간 드럼 휠 선택기' },
  { en: 'Select pickup time slot', id: 'Pilih slot waktu penjemputan', ko: '픽업 시간대 선택' },
  { en: 'Cancel', id: 'Batal', ko: '취소' },
  { en: 'Set schedule', id: 'Set jadwal', ko: '일정 확정' },
  { en: 'Trip Reservation Type', id: 'Tipe Reservasi Perjalanan', ko: '운행 예약 유형' },
  { en: 'Point-to-point', id: 'Point-to-point', ko: '편도 운행' },
  { en: 'Drop & pick up later', id: 'Drop & jemput nanti', ko: '하차 후 추후 픽업' },
  { en: 'Full business day', id: 'Seharian kerja', ko: '업무 시간 전일 대절' },
  { en: 'Full Day', id: 'Full Day (Seharian)', ko: '종일 대절' },
  { en: 'In 2h (Standard)', id: '2 Jam Lagi (Standar)', ko: '2시간 후 (기본)' },
  { en: 'In 4h', id: '4 Jam Lagi', ko: '4시간 후' },
  { en: 'Today Full Day', id: 'Hari Ini Seharian', ko: '오늘 종일 대절' },
  { en: 'Tomorrow Full Day', id: 'Besok Seharian', ko: '내일 종일 대절' },
  { en: 'Departure Date & Time *', id: 'Tanggal & Waktu Berangkat *', ko: '출발 일시 *' },
  { en: 'Drop-Off Departure *', id: 'Keberangkatan Drop-Off *', ko: '출발(하차) 일시 *' },
  { en: 'Post-Event Pick-Up Time *', id: 'Waktu Jemput Pulang Acara *', ko: '행사 후 픽업 일시 *' },
  { en: 'Final Return to Pool *', id: 'Pengembalian ke Pool *', ko: '최종 풀 복귀 일시 *' },
  { en: 'Full Day End Date & Time *', id: 'Waktu Selesai Seharian Penuh *', ko: '종일 대절 종료 일시 *' },
  { en: 'End Date & Time *', id: 'Tanggal & Waktu Selesai *', ko: '종료 일시 *' },
  { en: 'Departure & End Time', id: 'Waktu Berangkat & Selesai', ko: '출발 및 종료 시간' },
  { en: 'Return Date & Time *', id: 'Tanggal & Waktu Kembali *', ko: '귀환 일시 *' },
  { en: 'Urgent Reason *', id: 'Alasan Mendesak *', ko: '긴급 사유 *' },
  { en: 'Enter urgent reason (e.g. client site emergency, urgent VIP transport)...', id: 'Tulis alasan urgensi (misal: darurat site klien, transport VIP mendadak)...', ko: '긴급 사유를 입력하세요 (예: 거래처 긴급 지원, VIP 의전 등)...' },
  { en: 'Departure time cannot be in the past. Please select an upcoming departure time.', id: 'Waktu keberangkatan tidak boleh di masa lalu. Silakan pilih waktu mendatang.', ko: '출발 시간은 과거일 수 없습니다. 이후 시간을 선택해 주세요.' },
  { en: 'Custom schedule', id: 'Jadwal khusus', ko: '지정 일정' },

  // Reservation Types
  { en: 'Standard Trip', id: 'Perjalanan Standar', ko: '일반 운행' },
  { en: 'Full Day', id: 'Seharian Penuh', ko: '종일 대절' },
  { en: 'Drop & Pick Up', id: 'Antar & Jemput', ko: '왕복 배차' },
  { en: 'Full Day Reservation', id: 'Reservasi Seharian Penuh', ko: '종일 대절 예약' },
  { en: 'Drop & Pick Up Later', id: 'Antar & Jemput Nanti', ko: '행사 후 픽업 예약' },
  { en: 'Dedicated vehicle for the entire business day', id: 'Kendaraan khusus sepanjang hari kerja', ko: '업무 시간 전일 전담 배차' },
  { en: 'Drop off to event location, driver picks up after event finishes', id: 'Antar ke lokasi acara, driver menjemput setelah acara selesai', ko: '행사장 하차 후 종료 시 픽업' },

  // Vehicle Selection Step
  { en: 'Select Vehicle', id: 'Pilih Kendaraan', ko: '차량 선택' },
  { en: 'Vehicle Type', id: 'Tipe Kendaraan', ko: '차량 종류' },
  { en: 'All Categories', id: 'Semua Kategori', ko: '모든 차종' },
  { en: 'All', id: 'Semua', ko: '전체' },
  { en: 'Free Corporate Facility', id: 'Fasilitas Operasional Perusahaan', ko: '사내 업무용 무료 차량' },
  { en: 'Company facility for working purpose', id: 'Fasilitas perusahaan untuk keperluan dinas', ko: '업무 목적 회사 지원 차량' },
  { en: 'Seats', id: 'Kursi', ko: '인승' },
  { en: 'seats', id: 'kursi', ko: '인승' },
  { en: 'Available Now', id: 'Tersedia Sekarang', ko: '지금 이용 가능' },
  { en: 'Scheduled / In Use', id: 'Terjadwal / Digunakan', ko: '예약됨 / 사용 중' },
  { en: 'No vehicles registered in this category yet.', id: 'Belum ada kendaraan di kategori ini.', ko: '해당 차종의 등록된 차량이 없습니다.' },
  { en: 'Add Vehicle in Admin Console', id: 'Tambah Kendaraan di Konsol Admin', ko: '관리자 콘솔에서 차량 추가' },
  { en: 'Ready to Depart', id: 'Siap Berangkat', ko: '출발 준비 완료' },
  { en: 'Schedule', id: 'Jadwalkan', ko: '예약' },
  { en: 'Book', id: 'Pesan', ko: '예약' },

  // Order Summary & Confirmation
  { en: 'Almost there', id: 'Hampir selesai', ko: '거의 완료됨' },
  { en: 'Booking Summary', id: 'Ringkasan Pemesanan', ko: '예약 확인' },
  { en: 'Almost there! Check trip details before requesting booking.', id: 'Hampir selesai! Periksa rincian sebelum mengajukan booking.', ko: '거의 완료되었습니다! 예약 신청 전 상세 내역을 확인해 주세요.' },
  { en: 'Schedule & Reservation', id: 'Jadwal & Reservasi', ko: '일정 및 예약' },
  { en: 'Trip Purpose', id: 'Keperluan Perjalanan', ko: '운행 목적' },
  { en: 'Purpose of Trip', id: 'Keperluan Perjalanan', ko: '운행 목적' },
  { en: 'Purpose', id: 'Keperluan', ko: '목적' },
  { en: 'Passengers', id: 'Penumpang', ko: '동승자' },
  { en: 'Passenger Details', id: 'Rincian Penumpang', ko: '동승자 상세' },
  { en: 'Passenger Count', id: 'Jumlah Penumpang', ko: '탑승 인원' },
  { en: 'Passenger Nicknames', id: 'Nama Panggilan Penumpang', ko: '동승자 이름' },
  { en: 'Passenger Nicknames (Comma separated)', id: 'Nama Panggilan Penumpang (Pisahkan koma)', ko: '동승자 닉네임 (쉼표로 구분)' },
  { en: 'Notes', id: 'Catatan', ko: '메모' },
  { en: 'Dispatch Notes', id: 'Catatan Disposisi', ko: '배차 메모' },
  { en: 'Group & Driver', id: 'Grup & Driver', ko: '그룹 및 기사' },
  { en: 'Department & Driver', id: 'Departemen & Pengemudi', ko: '부서 및 기사' },
  { en: '* Mandatory', id: '* Wajib', ko: '* 필수' },
  { en: '* Required', id: '* Wajib diisi', ko: '* 필수' },
  { en: '✓ Filled', id: '✓ Terisi', ko: '✓ 입력됨' },
  { en: 'Done', id: 'Selesai', ko: '완료' },
  { en: 'Confirm', id: 'Konfirmasi', ko: '확인' },
  { en: 'Confirm Booking', id: 'Konfirmasi Pemesanan', ko: '예약 확정' },
  { en: 'Confirm & Request Booking', id: 'Konfirmasi & Kirim Booking', ko: '예약 확정 및 신청' },
  { en: 'Request GalaxyFleet', id: 'Pesan GalaxyFleet', ko: 'GalaxyFleet 배차 요청' },
  { en: 'Complete Details', id: 'Lengkapi Data', ko: '정보 입력' },
  { en: 'Fill Data', id: 'Lengkapi Data', ko: '정보 입력' },
  { en: 'Close', id: 'Tutup', ko: '닫기' },
  { en: 'Back', id: 'Kembali', ko: '뒤로' },
  { en: 'Save', id: 'Simpan', ko: '저장' },
  { en: 'Submit', id: 'Kirim', ko: '제출' },
  { en: 'Delete', id: 'Hapus', ko: '삭제' },
  { en: 'Edit', id: 'Ubah', ko: '수정' },

  // Sub-Modals & Validation Messages
  { en: 'Select operational purpose or enter custom purpose:', id: 'Pilih tujuan operasional atau masukkan tujuan khusus:', ko: '운행 목적을 선택하거나 직접 입력하세요:' },
  { en: 'Client visit', id: 'Kunjungan klien', ko: '고객사 미팅' },
  { en: 'Site audit', id: 'Audit lapangan', ko: '현장 실사' },
  { en: 'Airport transfer', id: 'Antar jemput bandara', ko: '공항 픽업/샌딩' },
  { en: 'Executive briefing', id: 'Briefing eksekutif', ko: '임원 보고' },
  { en: 'Trip Purpose *', id: 'Tujuan Perjalanan *', ko: '운행 목적 *' },
  { en: 'Example: Cikarang Plant Visit...', id: 'Contoh: Kunjungan Pabrik Cikarang...', ko: '예: 찌카랑 공장 방문...' },
  { en: 'Mandatory • Tap to select or enter purpose', id: 'Wajib diisi • Ketuk untuk pilih atau ketik tujuan', ko: '필수 입력 • 터치하여 목적 선택 또는 입력' },
  { en: 'Mandatory • Tap to enter passenger nickname', id: 'Wajib diisi • Ketuk untuk masukkan nama panggilan (nickname)', ko: '필수 입력 • 터치하여 동승자 닉네임 입력' },
  { en: 'Trip Purpose is mandatory. Please select or enter your trip purpose before booking.', id: 'Tujuan perjalanan (Purpose) wajib diisi. Silakan pilih atau ketik tujuan perjalanan Anda sebelum memesan.', ko: '운행 목적은 필수입니다. 예약 전 목적을 선택하거나 입력해 주세요.' },
  { en: 'Passenger data is mandatory. Please enter at least 1 passenger nickname.', id: 'Data penumpang (Passengers) wajib diisi. Masukkan minimal 1 nama panggilan penumpang.', ko: '동승자 명단은 필수입니다. 최소 1명의 동승자 닉네임을 입력해 주세요.' },
  { en: 'Please select an available vehicle first.', id: 'Silakan pilih kendaraan yang tersedia terlebih dahulu.', ko: '이용 가능한 차량을 먼저 선택해 주세요.' },
  { en: 'Please enter both pickup and destination locations.', id: 'Harap masukkan lokasi penjemputan dan tujuan.', ko: '출발지와 목적지를 모두 입력해 주세요.' },
  { en: 'Please select both departure and return dates/times.', id: 'Harap pilih tanggal/waktu berangkat dan kembali.', ko: '출발 및 귀환 일시를 모두 선택해 주세요.' },
  { en: 'Return time must be after departure time.', id: 'Waktu kembali harus setelah waktu keberangkatan.', ko: '귀환 시간은 출발 시간 이후여야 합니다.' },
  { en: 'Please complete Purpose and Passengers before booking', id: 'Lengkapi Purpose dan Passengers sebelum memesan', ko: '예약 전 목적과 동승자를 입력해 주세요' },
  { en: 'Submit Booking Request', id: 'Kirim Permintaan Booking', ko: '예약 신청서 제출' },
  { en: 'Mandatory to fill Purpose & Passengers', id: 'Wajib isi Purpose & Passengers', ko: '목적 및 동승자 필수 입력' },

  // Activity Tab
  { en: 'Ongoing', id: 'Berjalan', ko: '진행 중' },
  { en: 'History', id: 'Riwayat', ko: '완료 내역' },
  { en: 'No ongoing rides right now.', id: 'Tidak ada perjalanan yang sedang berlangsung saat ini.', ko: '현재 진행 중인 운행이 없습니다.' },
  { en: 'No completed trips yet.', id: 'Belum ada riwayat perjalanan selesai.', ko: '완료된 운행 기록이 없습니다.' },
  { en: 'Open Driver Dispatch', id: 'Buka Disposisi Driver', ko: '기사 배차 콘솔 열기' },
  { en: 'Book a ride', id: 'Pesan kendaraan', ko: '차량 예약하기' },

  // Statuses & Workflow
  { en: 'PENDING', id: 'Menunggu Persetujuan', ko: '승인 대기' },
  { en: 'PENDING_APPROVAL', id: 'Menunggu Persetujuan', ko: '승인 대기' },
  { en: 'AWAITING_HWS', id: 'Menunggu Head of WS Part', ko: 'WS 부서장 승인 대기' },
  { en: 'AWAITING HWS', id: 'Menunggu Head of WS Part', ko: 'WS 부서장 승인 대기' },
  { en: 'AWAITING_PIC', id: 'Menunggu Fleet PIC', ko: '차량 담당자 승인 대기' },
  { en: 'AWAITING PIC', id: 'Menunggu Fleet PIC', ko: '차량 담당자 승인 대기' },
  { en: 'APPROVED', id: 'Disetujui', ko: '승인됨' },
  { en: 'IN_PROGRESS', id: 'Dalam Perjalanan', ko: '운행 중' },
  { en: 'IN TRIP', id: 'Dalam Perjalanan', ko: '운행 중' },
  { en: 'COMPLETED', id: 'Selesai', ko: '완료됨' },
  { en: 'REJECTED', id: 'Ditolak', ko: '반려됨' },
  { en: 'CANCELLED', id: 'Dibatalkan', ko: '취소됨' },
  { en: 'Pending Approval', id: 'Menunggu Persetujuan', ko: '승인 대기' },
  { en: 'Approved', id: 'Disetujui', ko: '승인됨' },
  { en: 'In Progress', id: 'Dalam Perjalanan', ko: '운행 중' },
  { en: 'Completed', id: 'Selesai', ko: '완료됨' },
  { en: 'Rejected', id: 'Ditolak', ko: '반려됨' },
  { en: 'Cancelled', id: 'Dibatalkan', ko: '취소됨' },
  { en: 'Standby', id: 'Standby / Tersedia', ko: '대기 중' },
  { en: 'Assigned', id: 'Ditugaskan', ko: '배정됨' },
  { en: 'Available', id: 'Tersedia', ko: '이용 가능' },
  { en: 'On Duty', id: 'Sedang Bertugas', ko: '근무 중' },
  { en: 'Awaiting Dual-Approval', id: 'Menunggu Persetujuan Ganda', ko: '2차 승인 대기' },
  { en: 'Fleet Operation PIC', id: 'PIC Operasional Armada', ko: '차량 운영 담당자' },
  { en: 'Head Of WS Part', id: 'Head Of WS Part', ko: 'WS 부서장' },

  // Driver Dispatch Console
  { en: 'Driver Dispatch', id: 'Disposisi Driver', ko: '기사 배차' },
  { en: 'Online & Checked In', id: 'Online & Siap Tugas', ko: '온라인 및 출근 완료' },
  { en: 'Offline / Standby', id: 'Offline / Standby', ko: '오프라인 / 대기' },
  { en: 'Company Driver', id: 'Driver Perusahaan', ko: '사내 전담 기사' },
  { en: 'Driver duty console & car operational schedule', id: 'Konsol tugas driver & jadwal operasional mobil', ko: '기사 업무 콘솔 및 차량 운행 일정' },
  { en: 'Assigned Trips', id: 'Perjalanan Ditugaskan', ko: '배정된 운행' },
  { en: 'Start Trip', id: 'Mulai Perjalanan', ko: '운행 시작' },
  { en: 'Complete Trip', id: 'Selesaikan Perjalanan', ko: '운행 완료' },
  { en: 'Upload Receipt', id: 'Unggah Struk / Kuitansi', ko: '영수증 첨부' },
  { en: 'Expense Category', id: 'Kategori Pengeluaran', ko: '지출 항목' },
  { en: 'Amount', id: 'Jumlah (Rp)', ko: '금액' },
  { en: 'Description', id: 'Keterangan', ko: '설명' },
  { en: 'Toll', id: 'Tol', ko: '통행료' },
  { en: 'Fuel', id: 'BBM', ko: '주유비' },
  { en: 'Parking', id: 'Parkir', ko: '주차비' },
  { en: 'Maintenance', id: 'Perawatan', ko: '정비비' },
  { en: 'Other', id: 'Lainnya', ko: '기타' },
  { en: 'Submit Expense', id: 'Kirim Pengeluaran', ko: '지출 등록' },
  { en: 'Receipt image', id: 'Foto struk/bukti', ko: '영수증 사진' },

  // Admin Modules
  { en: 'Fleet Map', id: 'Peta Armada', ko: '차량 관제 지도' },
  { en: 'Fleet Live Map', id: 'Peta Armada Live', ko: '실시간 차량 관제' },
  { en: 'Admin Dispatch', id: 'Disposisi Admin', ko: '관리자 배차' },
  { en: 'Approvals & Dispatch', id: 'Persetujuan & Disposisi', ko: '승인 및 배차' },
  { en: 'Fleet Operations', id: 'Operasional Armada', ko: '차량 관리' },
  { en: 'Fleet, Drivers & Energy', id: 'Armada, Pengemudi & Energi', ko: '차량, 기사 및 에너지 관리' },
  { en: 'Analytics & Reports', id: 'Analitik & Laporan', ko: '통계 및 보고서' },
  { en: 'Analytics & Reports (IDR)', id: 'Analitik & Laporan (IDR)', ko: '통계 및 보고서 (IDR)' },
  { en: 'Audit Log', id: 'Log Audit', ko: '감사 로그' },
  { en: 'Audit Trail', id: 'Jejak Audit', ko: '감사 추적' },
  { en: 'Audit Log & Cybersecurity', id: 'Log Audit & Keamanan Siber', ko: '감사 로그 및 보안' },
  { en: 'GalaxyFleet Admin Console', id: 'Konsol Admin GalaxyFleet', ko: 'GalaxyFleet 관리자 콘솔' },
  { en: 'Vehicles', id: 'Kendaraan', ko: '차량' },
  { en: 'Drivers', id: 'Pengemudi', ko: '기사' },
  { en: 'Fuel & EV', id: 'BBM & EV', ko: '연료 및 전기차' },
  { en: 'Expenses', id: 'Pengeluaran', ko: '지출' },
  { en: 'Documents', id: 'Dokumen', ko: '문서' },
  { en: 'Total Vehicles', id: 'Total Kendaraan', ko: '총 차량 수' },
  { en: 'Active Bookings', id: 'Pemesanan Aktif', ko: '진행 중인 예약' },
  { en: 'Total Distance', id: 'Total Jarak', ko: '총 주행거리' },
  { en: 'Approve', id: 'Setujui', ko: '승인' },
  { en: 'Reject', id: 'Tolak', ko: '반려' },
  { en: 'Reassign', id: 'Tugaskan Ulang', ko: '재배정' },
  { en: 'Reason for rejection', id: 'Alasan penolakan', ko: '반려 사유' },
  { en: 'Assign Driver', id: 'Tugaskan Driver', ko: '기사 배정' },
  { en: 'Select Driver', id: 'Pilih Driver', ko: '기사 선택' },

  // Auth & Profile
  { en: 'Sign In to GalaxyFleet', id: 'Masuk ke GalaxyFleet', ko: 'GalaxyFleet 로그인' },
  { en: 'Register Account', id: 'Daftar Akun Baru', ko: '새 계정 등록' },
  { en: 'Password', id: 'Kata Sandi', ko: '비밀번호' },
  { en: 'Remember Me', id: 'Ingat Saya', ko: '로그인 유지' },
  { en: "Don't have an account?", id: 'Belum punya akun?', ko: '계정이 없으신가요?' },
  { en: 'Already have an account?', id: 'Sudah punya akun?', ko: '이미 계정이 있으신가요?' },
  { en: 'Create Account', id: 'Buat Akun', ko: '계정 생성' },
  { en: 'Awaiting Administrator Approval', id: 'Menunggu Persetujuan Administrator', ko: '관리자 승인 대기 중' },
  { en: 'User Profile', id: 'Profil Pengguna', ko: '사용자 프로필' },
  { en: 'Account Information', id: 'Informasi Akun', ko: '계정 정보' },
  { en: 'Username', id: 'Nama Pengguna', ko: '아이디' },
  { en: 'Nickname', id: 'Nama Panggilan', ko: '닉네임' },
  { en: 'Department', id: 'Departemen', ko: '부서' },
  { en: 'Role', id: 'Peran', ko: '직책' },
  { en: 'Group', id: 'Grup', ko: '그룹' },
  { en: 'Current Password', id: 'Kata Sandi Saat Ini', ko: '현재 비밀번호' },
  { en: 'New Password', id: 'Kata Sandi Baru', ko: '새 비밀번호' },
  { en: 'Confirm New Password', id: 'Konfirmasi Kata Sandi Baru', ko: '새 비밀번호 확인' },
  { en: 'Update Password', id: 'Perbarui Kata Sandi', ko: '비밀번호 변경' },
  { en: 'Password updated successfully', id: 'Kata sandi berhasil diperbarui', ko: '비밀번호가 성공적으로 변경되었습니다' },
  { en: 'Enter current password', id: 'Masukkan kata sandi saat ini', ko: '현재 비밀번호 입력' },
  { en: 'Enter new password', id: 'Masukkan kata sandi baru', ko: '새 비밀번호 입력' },
  { en: 'Edit Profile', id: 'Ubah Profil', ko: '프로필 수정' },
  { en: 'Edit Profile & Details', id: 'Ubah Profil & Detail', ko: '프로필 및 상세 정보 수정' },
  { en: 'Change Account Password', id: 'Ganti Kata Sandi Akun', ko: '계정 비밀번호 변경' },
  { en: 'Push Notifications', id: 'Notifikasi Push', ko: '푸시 알림' },
  { en: 'Mark all as read', id: 'Tandai semua sudah dibaca', ko: '모두 읽음으로 표시' },
  { en: 'Mark all read', id: 'Tandai semua dibaca', ko: '모두 읽음으로 표시' },
  { en: 'Enable Real-Time Notifications', id: 'Aktifkan Notifikasi Real-Time', ko: '실시간 알림 활성화' },
  { en: 'Enable Real-Time Alerts', id: 'Aktifkan Notifikasi Real-Time', ko: '실시간 알림 활성화' },
  { en: 'Get instant push alerts for car approvals, driver dispatches, and operations.', id: 'Terima notifikasi instan untuk persetujuan mobil, disposisi driver, dan operasional.', ko: '차량 승인, 기사 배차 및 운행 알림을 실시간으로 받아보세요.' },
  { en: 'Get instant alerts for car approvals, dispatches, and trips.', id: 'Terima notifikasi instan untuk persetujuan mobil, disposisi, dan perjalanan.', ko: '차량 승인, 배차 및 운행 알림을 실시간으로 받아보세요.' },
  { en: 'Allow Alerts', id: 'Izinkan Notifikasi', ko: '알림 허용' },
  { en: 'Dismiss', id: 'Tutup', ko: '닫기' },
  { en: 'Allow', id: 'Izinkan', ko: '허용' },
  { en: 'Later', id: 'Nanti', ko: '나중에' },

  // Profile Modal & Menu
  { en: 'Profile Details', id: 'Detail Profil', ko: '프로필 정보' },
  { en: 'Change Password', id: 'Ganti Kata Sandi', ko: '비밀번호 변경' },
  { en: 'Upload New Photo', id: 'Unggah Foto Baru', ko: '새 사진 업로드' },
  { en: 'Remove Photo', id: 'Hapus Foto', ko: '사진 삭제' },
  { en: 'Full Name / Display Nickname', id: 'Nama Lengkap / Nama Panggilan', ko: '이름 / 닉네임' },
  { en: 'Contact Phone Number (WhatsApp / Mobile)', id: 'Nomor Telepon Kontak (WhatsApp / HP)', ko: '연락처 (WhatsApp / 휴대전화)' },
  { en: 'System Role', id: 'Peran Sistem', ko: '시스템 역할' },
  { en: 'Assigned Group', id: 'Grup Ditugaskan', ko: '소속 그룹' },
  { en: 'Saving...', id: 'Menyimpan...', ko: '저장 중...' },
  { en: 'Save Profile', id: 'Simpan Profil', ko: '프로필 저장' },
  { en: 'Updating...', id: 'Memperbarui...', ko: '변경 중...' },
  { en: 'Install GalaxyFleet App', id: 'Instal Aplikasi GalaxyFleet', ko: 'GalaxyFleet 앱 설치' },
  { en: 'Driver Dispatch Console', id: 'Konsol Disposisi Driver', ko: '기사 배차 콘솔' },
  { en: 'Admin Command Console', id: 'Konsol Komando Admin', ko: '관리자 관제 콘솔' },
  { en: 'Update display nickname, phone & photo', id: 'Perbarui nama panggilan, telepon & foto', ko: '닉네임, 연락처 및 사진 수정' },
  { en: 'Update login password securely', id: 'Perbarui kata sandi dengan aman', ko: '비밀번호 안전하게 변경' },
  { en: 'Active on this device', id: 'Aktif di perangkat ini', ko: '이 기기에서 활성화됨' },
  { en: 'Receive booking & dispatch updates', id: 'Terima pembaruan booking & disposisi', ko: '예약 및 배차 알림 수신' },
  { en: 'Add shortcut to your home screen', id: 'Tambah pintasan ke layar utama', ko: '홈 화면에 바로가기 추가' },
  { en: 'View assigned orders & periodic GPS check-ins', id: 'Lihat pesanan tugas & check-in GPS berkala', ko: '배정된 주문 및 주기적 GPS 체크인 확인' },
  { en: 'Approvals, vehicles, analytics & audit log', id: 'Persetujuan, kendaraan, analitik & log audit', ko: '승인, 차량, 통계 및 감사 로그' },
  { en: 'Phone', id: 'Telepon', ko: '전화' },

  // Inbox
  { en: 'Push notifications enabled (Send test)', id: 'Notifikasi push aktif (Kirim tes)', ko: '푸시 알림 활성화됨 (테스트 발송)' },
  { en: 'Enable Push Alerts', id: 'Aktifkan Notifikasi Push', ko: '푸시 알림 활성화' },
  { en: "You're all caught up! Alerts appear here.", id: 'Semua sudah beres! Notifikasi akan muncul di sini.', ko: '모두 확인했습니다! 새로운 알림이 여기에 표시됩니다.' },

  // Driver Dispatch Console
  { en: 'Duty & Trips', id: 'Tugas & Perjalanan', ko: '업무 및 운행' },
  { en: 'Car Timetable & Schedule', id: 'Jadwal & Agenda Mobil', ko: '차량 운행 시간표 및 일정' },
  { en: 'All Cars', id: 'Semua Mobil', ko: '모든 차량' },
  { en: 'Booked Today', id: 'Terjadwal Hari Ini', ko: '오늘 예약됨' },
  { en: 'Ready to Drive — Duty Active', id: 'Siap Mengemudi — Tugas Aktif', ko: '운행 준비 완료 — 근무 중' },
  { en: 'Step 1: Confirm Ready to Drive & Work', id: 'Langkah 1: Konfirmasi Siap Mengemudi & Bekerja', ko: '1단계: 운행 준비 및 출근 확인' },
  { en: 'Confirm Ready to Drive & Send Check-In Location', id: 'Konfirmasi Siap Mengemudi & Kirim Lokasi Check-In', ko: '운행 준비 확인 및 출근 위치 전송' },
  { en: 'Update Check-In Location', id: 'Perbarui Lokasi Check-In', ko: '체크인 위치 업데이트' },
  { en: 'Go Offline', id: 'Mode Offline', ko: '오프라인 전환' },
  { en: 'Reimbursements & Receipts', id: 'Klaim Biaya & Kuitansi', ko: '경비 청구 및 영수증' },
  { en: 'Upload Parking, Gas, Charging (EV), and Toll receipts for reimbursement approval', id: 'Unggah kuitansi Parkir, BBM, Charging (EV), dan Tol untuk persetujuan klaim biaya', ko: '주차비, 주유비, 충전비(EV), 통행료 영수증을 업로드하여 정산 승인을 받으세요' },
  { en: 'Edit Profile & Password', id: 'Ubah Profil & Kata Sandi', ko: '프로필 및 비밀번호 수정' },
  { en: 'Update Photo', id: 'Perbarui Foto', ko: '사진 변경' },
  { en: 'My Driver Agenda (Today)', id: 'Agenda Pengemudi Saya (Hari Ini)', ko: '내 운행 일정 (오늘)' },
  { en: 'Free all day', id: 'Kosong sepanjang hari', ko: '하루 종일 이용 가능' },
  { en: 'Acknowledge Order & Confirm Ready', id: 'Konfirmasi Terima Pesanan & Siap', ko: '주문 접수 및 준비 완료' },
  { en: 'Mandatory Start Odometer Photo', id: 'Foto Odometer Awal Wajib', ko: '출발 주행거리 계기판 사진 (필수)' },
  { en: 'Mandatory Completion Odometer Photo', id: 'Foto Odometer Selesai Wajib', ko: '도착 주행거리 계기판 사진 (필수)' },
  { en: 'Start Odometer (km)', id: 'Odometer Awal (km)', ko: '출발 주행거리 (km)' },
  { en: 'End Odometer', id: 'Odometer Akhir', ko: '도착 주행거리' },

  // Auth Screen
  { en: 'Enter your username', id: 'Masukkan username Anda', ko: '아이디를 입력하세요' },
  { en: 'Enter your password', id: 'Masukkan kata sandi Anda', ko: '비밀번호를 입력하세요' },
  { en: 'Enter your nickname', id: 'Masukkan nama panggilan Anda', ko: '닉네임을 입력하세요' },
  { en: 'Minimum 6 characters', id: 'Minimal 6 karakter', ko: '최소 6자 이상' },
  { en: 'Account Type', id: 'Tipe Akun', ko: '계정 유형' },
  { en: 'User / Employee (Book & Reserve Cars)', id: 'Pengguna / Karyawan (Pesan & Reservasi Mobil)', ko: '임직원 / 사용자 (차량 예약 및 이용)' },
  { en: 'Company Driver (Receive Dispatch Orders)', id: 'Driver Perusahaan (Terima Pesanan Tugas)', ko: '전담 기사 (배차 및 운행 수행)' },
  { en: 'Submit Registration', id: 'Kirim Pendaftaran', ko: '가입 신청' },

  // Fleet Ops subtabs (exact and uppercase keys)
  { en: 'VEHICLES', id: 'KENDARAAN', ko: '차량' },
  { en: 'DRIVERS', id: 'PENGEMUDI', ko: '기사' },
  { en: 'GROUPS', id: 'GRUP', ko: '그룹' },
  { en: 'FUEL_EV', id: 'BBM & EV', ko: '연료/전기차' },
  { en: 'MAINTENANCE', id: 'PERAWATAN', ko: '정비' },
  { en: 'EXPENSES', id: 'PENGELUARAN', ko: '지출' },
  { en: 'DOCUMENTS', id: 'DOKUMEN', ko: '문서' },

  // Super-App Home (Pic 1) & Booking Landing (Pic 2)
  { en: 'Company Facility', id: 'Fasilitas Perusahaan', ko: '사내 지원 시설' },
  { en: 'Zero Operational Cost (Rp0)', id: 'Bebas Biaya Operasional (Rp0)', ko: '업무 비용 무료 (Rp0)' },
  { en: 'Book Car', id: 'Pesan Mobil', ko: '차량 예약' },
  { en: 'Official Car', id: 'Mobil Dinas', ko: '업무용 차량' },
  { en: 'Shuttle Bus', id: 'Bus Jemputan', ko: '통근 버스' },
  { en: 'VIP / Executive', id: 'VIP / Direksi', ko: 'VIP / 임원' },
  { en: 'Logistics Transport', id: 'Kirim Logistik', ko: '물류 배송' },
  { en: 'Favorite Routes', id: 'Rute Favorit', ko: '자주 가는 경로' },
  { en: 'Fleet Helpdesk', id: 'Bantuan Armada', ko: '차량 지원센터' },
  { en: 'Your Frequent Destinations', id: 'Pilihan kamu biasanya', ko: '자주 찾는 목적지' },
  { en: 'Where to today?', id: 'Mau ke mana hari ini?', ko: '어디로 이동하시나요?' },
  { en: 'Under Development', id: 'Sedang Dikembangkan', ko: '개발 중' },
  { en: 'Under Dev', id: 'Tahap Dev', ko: '개발 중' },
  { en: 'Shuttle Bus service is currently under development.', id: 'Bus Jemputan sedang dalam tahap pengembangan (Under Development).', ko: '셔틀버스 서비스는 현재 개발 중입니다 (Under Development).' },
  { en: 'Seamless corporate mobility with GalaxyFleet', id: 'Pergi dinas operasional mudah dengan GalaxyFleet', ko: 'GalaxyFleet과 함께하는 편리한 업무 이동' },
  { en: 'Travel on duty with your team • Zero-cost corporate vehicle facility', id: 'Pergi dinas bersama tim • Fasilitas kendaraan dinas bebas biaya', ko: '팀원과 함께 업무 이동 • 사내 차량 무료 지원' },
  { en: 'Search corporate services or destinations...', id: 'Cari layanan dinas atau tujuan...', ko: '업무 서비스 또는 목적지 검색...' },

  // Driver Console & Gojek Driver Reference
  { en: 'Trip Log', id: 'Log Perjalanan', ko: '운행 일지' },
  { en: 'Duty', id: 'Tugas', ko: '근무' },
  { en: 'Account', id: 'Akun', ko: '계정' },
  { en: 'Messages', id: 'Pesan', ko: '메시지' },
  { en: 'Ready for Duty', id: 'Siap Tugas', ko: '근무 대기' },
  { en: 'Switching to online...', id: 'Mengubah jadi online...', ko: '온라인 상태로 전환 중...' },
  { en: 'You are now online', id: 'Anda sekarang online', ko: '현재 온라인 상태입니다' },
  { en: "Let's start duty!", id: 'Mulai kerja, yuk!', ko: '업무를 시작해 볼까요!' },
  { en: 'in service driving', id: 'dalam dinas menyetir', ko: '운행 중' },
  { en: 'Total Driving Time', id: 'Total Waktu Menyetir', ko: '총 운행 시간' },
  { en: 'Trips Completed', id: 'Perjalanan Selesai', ko: '완료된 운행' },
  { en: 'Assigned Vehicle', id: 'Kendaraan Ditugaskan', ko: '배정 차량' },
  { en: 'SIM License', id: 'Surat Izin Mengemudi (SIM)', ko: '운전면허증' },
  { en: 'Corporate Driver Profile', id: 'Profil Driver Perusahaan', ko: '전담 기사 프로필' },
  { en: 'App Version', id: 'Versi Aplikasi', ko: '앱 버전' },

  // Prototype Simple Mobile Flow & Admin Mobile Navigation
  { en: 'Search services', id: 'Cari layanan', ko: '서비스 검색' },
  { en: 'Search services, cars, destinations...', id: 'Cari layanan, mobil, tujuan...', ko: '서비스, 차량, 목적지 검색...' },
  { en: 'Quick Destinations', id: 'Pilihan cepat buatmu', ko: '빠른 목적지 선택' },
  { en: 'Ready for official travel', id: 'Siap untuk perjalanan dinas Anda', ko: '업무 출장 준비 완료' },
  { en: 'Available • 8 Cars', id: 'Tersedia • 8 Unit', ko: '이용 가능 • 8대' },
  { en: 'Ready for Duty', id: 'Siap Jalan', ko: '운행 준비 완료' },
  { en: 'Office Route', id: 'Rute Kantor', ko: '사무실 노선' },
  { en: 'Book in Advance', id: 'Pesan di Depan', ko: '사전 예약' },
  { en: 'Book Now', id: 'Pesan Sekarang', ko: '지금 예약' },
  { en: 'Company Car', id: 'Mobil Kantor', ko: '회사 차량' },
  { en: 'Trip Log', id: 'Riwayat Trip', ko: '운행 기록' },
  { en: 'Recent Activity', id: 'Aktivitas Terbaru', ko: '최근 활동' },
  { en: 'Car', id: 'Mobil', ko: '차량' },
  { en: 'No bookings yet', id: 'Belum ada booking', ko: '예약 내역이 없습니다' },
  { en: 'Tap Car to start a booking.', id: 'Ketuk Mobil untuk mulai memesan.', ko: '차량을 눌러 예약을 시작하세요.' },
  { en: 'Operational Car', id: 'Mobil Operasional', ko: '업무용 차량' },
  { en: 'Where to,', id: 'Mau pergi,', ko: '어디로 가시나요,' },
  { en: 'Operational cars ready to roll.', id: 'Mobil operasional siap jalan.', ko: '업무용 차량이 대기 중입니다.' },
  { en: 'Booking reviewed before departure', id: 'Booking dicek sebelum berangkat', ko: '출발 전 승인 검토가 진행됩니다' },
  { en: 'Reviewed by Fleet PIC & Head of WS. Check status here.', id: 'Disetujui Fleet PIC & Head of WS sebelum jalan. Cek di sini.', ko: '차량 담당자 및 부서장 승인 후 운행됩니다. 상태를 확인하세요.' },
  { en: 'Internal Work Fleet • Chauffeur Included', id: 'Armada Dinas Internal • Termasuk Driver', ko: '사내 업무용 차량 • 전담 기사 포함' },
  { en: 'All Fleet', id: 'Semua Armada', ko: '전체 차량' },
  { en: 'Electric EV', id: 'Listrik EV', ko: '전기차 EV' },
  { en: 'Executive & MPV', id: 'Eksekutif & MPV', ko: '승합 및 MPV' },
  { en: 'Shuttle (Dev)', id: 'Shuttle (Dev)', ko: '셔틀 (개발중)' },
  { en: 'Ready', id: 'Siap', ko: '대기' },
  { en: 'Busy', id: 'Terpakai', ko: '운행 중' },
  { en: 'Map', id: 'Peta', ko: '지도' },
  { en: 'Fleet', id: 'Armada', ko: '차량' },
  { en: 'Reports', id: 'Laporan', ko: '보고서' },
  { en: 'Audit', id: 'Audit', ko: '감사' },
  { en: 'Pending Account Registrations', id: 'Pendaftaran Akun Menunggu', ko: '가입 승인 대기 계정' },
  { en: 'Send Upcoming Push Reminders', id: 'Kirim Pengingat Jadwal Push', ko: '예약 알림 푸시 발송' },
  { en: 'All registered accounts have been reviewed.', id: 'Semua akun terdaftar telah ditinjau.', ko: '모든 가입 계정이 검토되었습니다.' },
  { en: 'Vehicle Bookings & Dispatch Queue', id: 'Antrean Booking & Disposisi Kendaraan', ko: '차량 예약 및 배차 대기열' },
  { en: 'No vehicle bookings submitted yet.', id: 'Belum ada pemesanan kendaraan.', ko: '등록된 차량 예약이 없습니다.' },
  { en: 'Review & Dispatch', id: 'Tinjau & Disposisi', ko: '검토 및 배차' },
  { en: 'Manage', id: 'Kelola', ko: '관리' },
  { en: 'User Registry & Account Management', id: 'Daftar Pengguna & Manajemen Akun', ko: '사용자 등록 및 계정 관리' },
  { en: 'Create User', id: 'Buat Pengguna', ko: '사용자 생성' },
  { en: 'Deactivate', id: 'Nonaktifkan', ko: '비활성화' },
  { en: 'Activate', id: 'Aktifkan', ko: '활성화' },
  { en: 'Mandatory: Fill Purpose & Passengers before booking', id: 'Wajib isi: Keperluan & Penumpang sebelum memesan', ko: '필수 입력: 예약 전 운행 목적과 동승자를 입력하세요' },
  { en: 'Assigned Dedicated Car', id: 'Mobil Khusus Ditugaskan', ko: '전담 배정 차량' },
  { en: 'Driver dispatch console', id: 'Konsol disposisi driver', ko: '기사 배차 콘솔' },
  { en: 'Status updated to Offline', id: 'Status berubah ke Offline', ko: '오프라인 상태로 전환되었습니다' },
  { en: 'Online', id: 'Online', ko: '온라인' },
  { en: 'Offline', id: 'Offline', ko: '오프라인' },
  { en: 'Reimbursements', id: 'Klaim Biaya', ko: '경비 청구' },
  { en: 'Driver Reimbursements', id: 'Klaim Biaya Driver', ko: '기사 경비 청구' },
  { en: 'Upload Parking, Gas, EV Charging, and Toll receipts', id: 'Unggah struk Parkir, BBM, Pengisian EV, dan Tol', ko: '주차, 주유, EV 충전, 통행료 영수증을 업로드하세요' },
  { en: 'No reimbursement claims submitted yet.', id: 'Belum ada pengajuan klaim biaya.', ko: '아직 제출된 경비 청구가 없습니다.' },

  // Additional Employee, Driver & Admin UI Phrases (Comprehensive Coverage)
  { en: 'Waiting for approval', id: 'Menunggu persetujuan', ko: '승인 대기 중' },
  { en: 'Approved & Dispatched', id: 'Disetujui & Dikirim', ko: '승인 및 배차 완료' },
  { en: 'Request sent', id: 'Permintaan terkirim', ko: '요청 전송됨' },
  { en: 'Booking Approved!', id: 'Booking Disetujui!', ko: '예약 승인 완료!' },
  { en: 'Booking Request Rejected', id: 'Permintaan Booking Ditolak', ko: '예약 요청 반려됨' },
  { en: 'Awaiting Fleet Operation PIC Urgent Approval', id: 'Menunggu Persetujuan Mendesak PIC Armada', ko: '차량 담당자 긴급 승인 대기 중' },
  { en: 'Awaiting Fleet Operation PIC Consent (Stage 1)', id: 'Menunggu Persetujuan PIC Operasional Armada (Tahap 1)', ko: '1단계: 차량 운영 담당자 동의 대기 중' },
  { en: 'Awaiting Head Of WS Part Review', id: 'Menunggu Tinjauan Head Of WS Part', ko: 'WS 부서장 검토 대기 중' },
  { en: 'Awaiting Head Of WS Part Approval (Stage 2)', id: 'Menunggu Persetujuan Head Of WS Part (Tahap 2)', ko: '2단계: WS 부서장 최종 승인 대기 중' },
  { en: 'Awaiting Fleet PIC Dispatch', id: 'Menunggu Disposisi Fleet PIC', ko: '차량 담당자 배차 대기 중' },
  { en: 'Stage 1 Approved', id: 'Tahap 1 Disetujui', ko: '1단계 승인 완료' },
  { en: 'Stage 1: Fleet PIC Consent', id: 'Tahap 1: Persetujuan Fleet PIC', ko: '1단계: 차량 담당자 동의' },
  { en: 'Stage 2: Head Of WS Approval', id: 'Tahap 2: Persetujuan Head Of WS', ko: '2단계: WS 부서장 승인' },
  { en: 'Sequential Approval Hierarchy', id: 'Hierarki Persetujuan Berurutan', ko: '순차적 승인 체계' },
  { en: 'Step 1: Fleet Operation PIC must consent first before Step 2: Head Of WS Part can approve.', id: 'Tahap 1: PIC Operasional Armada wajib menyetujui lebih dulu sebelum Tahap 2: Head Of WS Part dapat menyetujui.', ko: '1단계 차량 운영 담당자 동의 후 2단계 WS 부서장 승인이 가능합니다.' },
  { en: 'Awaiting Stage 1 (Fleet Operation PIC Consent) first', id: 'Menunggu Tahap 1 (Persetujuan PIC Armada) terlebih dahulu', ko: '1단계(차량 담당자 동의) 완료 대기 중' },
  { en: 'Consent as Fleet Operation PIC (Stage 1)', id: 'Setujui sebagai PIC Operasional Armada (Tahap 1)', ko: '차량 담당자 동의 (1단계)' },
  { en: 'Approve & Dispatch as Head Of WS (Stage 2)', id: 'Setujui & Disposisi sebagai Head Of WS (Tahap 2)', ko: 'WS 부서장 최종 승인 및 배차 (2단계)' },
  { en: 'Approve & Delegate as Admin', id: 'Setujui & Delegasikan sebagai Admin', ko: '관리자 권한으로 즉시 승인 및 배차' },
  { en: 'Open Active Trip & Driver Info', id: 'Buka Info Perjalanan & Driver Aktif', ko: '진행 중인 운행 및 기사 정보 열기' },
  { en: 'Dismiss & Return to Home', id: 'Tutup & Kembali ke Beranda', ko: '닫고 홈으로 돌아가기' },
  { en: 'Sync Status', id: 'Sinkronkan Status', ko: '상태 동기화' },
  { en: 'Cancel Request', id: 'Batalkan Permintaan', ko: '요청 취소' },
  { en: 'Cancel Booking', id: 'Batalkan Booking', ko: '예약 취소' },
  { en: 'Cancel Approved Booking', id: 'Batalkan Booking yang Disetujui', ko: '승인된 예약 취소' },
  { en: 'Plans changed? You can cancel this booking to free the vehicle slot.', id: 'Rencana berubah? Anda dapat membatalkan booking ini agar slot mobil tersedia kembali.', ko: '일정이 변경되셨나요? 예약을 취소하여 차량 슬롯을 비울 수 있습니다.' },
  { en: 'I Am Here / Confirm Boarding', id: 'Saya Sudah di Mobil / Konfirmasi Naik', ko: '탑승 확인 (출발 대기)' },
  { en: 'Boarding Confirmed', id: 'Konfirmasi Naik Tercatat', ko: '탑승 확인 완료' },
  { en: 'Boarding Confirmed • Ready for Driver Start Trip', id: 'Penumpang Sudah Naik • Siap Driver Mulai Jalan', ko: '탑승 확인됨 • 기사 출발 대기' },
  { en: 'Departure Reminder (10 Min Warning)', id: 'Pengingat Keberangkatan (10 Menit Sebelum Jalan)', ko: '출발 10분 전 알림' },
  { en: 'Auto-cancels 20 minutes after scheduled departure if passenger does not show up.', id: 'Otomatis dibatalkan 20 menit setelah jadwal berangkat jika penumpang tidak hadir.', ko: '출발 시간 후 20분 이내 미탑승 시 자동 취소됩니다.' },
  { en: 'Please confirm boarding or ask driver to start trip within 20 minutes of departure.', id: 'Harap konfirmasi naik atau minta driver mulai perjalanan dalam 20 menit dari jadwal berangkat.', ko: '출발 후 20분 이내에 탑승 확인을 누르거나 기사에게 운행 시작을 요청하세요.' },
  { en: 'Pre-Booking Confirmation', id: 'Konfirmasi Sebelum Booking', ko: '예약 최종 확인' },
  { en: 'Review your schedule and trip details before submitting your booking request.', id: 'Periksa kembali jadwal dan rincian perjalanan Anda sebelum mengirim permintaan booking.', ko: '예약 요청을 제출하기 전에 일정과 운행 정보를 확인하세요.' },
  { en: 'Default departure is set to 2 hours from now. Need to leave earlier? Tap Change Schedule.', id: 'Waktu berangkat otomatis diatur 2 jam dari sekarang. Perlu berangkat lebih cepat/mendesak? Ketuk Ubah Jadwal.', ko: '기본 출발 시간은 현재로부터 2시간 후로 설정됩니다. 긴급 출발이 필요하시면 일정 변경을 누르세요.' },
  { en: 'Urgent Departure (< 2 Hours From Now)', id: 'Keberangkatan Mendesak (< 2 Jam Dari Sekarang)', ko: '긴급 출발 (현재로부터 2시간 이내)' },
  { en: 'You selected a departure time less than 2 hours from now. Would you like to keep this urgent time or adjust the schedule?', id: 'Anda memilih waktu keberangkatan kurang dari 2 jam dari sekarang. Apakah Anda yakin ingin jadwal mendesak ini atau ingin mengubah jadwal?', ko: '출발 시간이 현재로부터 2시간 이내입니다. 긴급 일정으로 진행하시겠습니까, 아니면 시간을 변경하시겠습니까?' },
  { en: 'Adjust Schedule Time', id: 'Ubah Waktu Jadwal', ko: '출발 시간 변경' },
  { en: 'Confirm & Submit Booking', id: 'Konfirmasi & Kirim Booking', ko: '예약 확정 및 제출' },
  { en: 'Pick Destination on Map', id: 'Pilih Tujuan di Peta', ko: '지도에서 목적지 선택' },
  { en: 'Select via map', id: 'Pilih lewat peta', ko: '지도에서 선택' },
  { en: 'Saved places', id: 'Tempat tersimpan', ko: '저장된 장소' },
  { en: 'Confirm pickup spot', id: 'Konfirmasi titik jemput', ko: '픽업 지점 확인' },
  { en: 'Use GPS', id: 'Gunakan GPS', ko: 'GPS 사용' },
  { en: 'Quick Corporate Locations', id: 'Lokasi Korporat Cepat', ko: '주요 사내 거점' },
  { en: 'Driver provided', id: 'Termasuk pengemudi', ko: '전담 기사 포함' },
  { en: 'Company driver assigned & schedule locked', id: 'Driver perusahaan ditugaskan & jadwal dikunci', ko: '사내 기사 배정 및 일정 고정' },
  { en: 'Included', id: 'Termasuk', ko: '포함됨' },
  { en: 'Self-drive', id: 'Lepas kunci (Self-drive)', ko: '자가 운전' },
  { en: 'Disabled by company policy', id: 'Dinonaktifkan sesuai kebijakan perusahaan', ko: '회사 정책에 의해 비활성화됨' },
  { en: 'Auto-assign on Admin approval', id: 'Otomatis ditugaskan saat disetujui Admin', ko: '관리자 승인 시 자동 배정' },
  { en: 'Petty Cash Balance', id: 'Saldo Kas Kecil (Petty Cash)', ko: '소액 현금(페티캐시) 잔액' },
  { en: 'Driver Petty Cash Wallet', id: 'Dompet Petty Cash Driver', ko: '기사 소액 현금(페티캐시) 지갑' },
  { en: 'Cash parking and operational fees are deducted from your Petty Cash float and replenished upon Admin/Fleet PIC approval.', id: 'Biaya parkir tunai dan operasional dipotong dari saldo Petty Cash Anda dan diisi kembali saat klaim disetujui Admin/Fleet PIC.', ko: '현금 주차비 및 운행 경비는 페티캐시 잔액에서 차감되며 관리자 승인 시 보충됩니다.' },
  { en: 'Pending Petty Cash Claims', id: 'Klaim Petty Cash Menunggu', ko: '승인 대기 중인 페티캐시 청구' },
  { en: 'Reimbursed to Petty Cash', id: 'Telah Direimburse ke Petty Cash', ko: '페티캐시 보충 완료액' },
  { en: 'Payment Source', id: 'Sumber Pembayaran', ko: '결제 수단' },
  { en: 'Petty Cash (Cash Parking / Operational)', id: 'Petty Cash (Parkir Tunai / Operasional)', ko: '페티캐시 (현금 주차/운행비)' },
  { en: 'Driver Personal Advance (Reimburse)', id: 'Talangan Pribadi Driver (Reimburse)', ko: '기사 개인 선결제 (정산 청구)' },
  { en: 'Top Up Petty Cash', id: 'Top Up Saldo Petty Cash', ko: '페티캐시 잔액 충전' },
  { en: 'Assigned Operational Vehicle (Auto-Filled)', id: 'Kendaraan Operasional Ditugaskan (Otomatis Terisi)', ko: '배정된 운행 차량 (자동 입력됨)' },
  { en: 'Locked to your logged-in driver account so reimbursements never mix with other drivers.', id: 'Dikunci ke akun driver Anda agar klaim reimbursement tidak tercampur dengan driver lain.', ko: '로그인한 기사 계정에 고정되어 다른 기사의 정산 내역과 섞이지 않습니다.' },
  { en: 'Remove Photo / Cancel Upload', id: 'Hapus Foto / Batalkan Unggahan', ko: '사진 삭제 / 업로드 취소' },
  { en: 'Delete Receipt Photo', id: 'Hapus Foto Struk', ko: '영수증 사진 삭제' },
  { en: 'Delete Claim', id: 'Hapus Klaim', ko: '청구 내역 삭제' },
  { en: 'My Assigned Schedule Only', id: 'Hanya Jadwal Tugas Saya', ko: '내 배정 일정만 표시' },
  { en: 'Drivers can view their own assigned schedule only. Full fleet schedule is restricted to Admin, Fleet PIC, and Head of WS.', id: 'Driver hanya dapat melihat jadwal miliknya sendiri. Jadwal seluruh armada hanya untuk Admin, Fleet PIC, dan Head of WS.', ko: '기사는 본인의 배정 일정만 볼 수 있습니다. 전체 차량 일정은 관리자, 차량 담당자 및 부서장만 열람 가능합니다.' },
  { en: 'Fleet Schedule', id: 'Jadwal Armada', ko: '차량 운행 일정' },
  { en: 'Live operational timetable & dedicated drivers', id: 'Jadwal operasional langsung & pengemudi khusus', ko: '실시간 운행 시간표 및 전담 기사' },
  { en: 'Live Availability', id: 'Ketersediaan Live', ko: '실시간 현황' },
  { en: 'Select & Book This Vehicle', id: 'Pilih & Pesan Kendaraan Ini', ko: '이 차량 선택 및 예약' },
  { en: 'No dispatch orders assigned to you yet.', id: 'Belum ada perintah disposisi yang ditugaskan kepada Anda.', ko: '아직 배정된 운행 명령이 없습니다.' },
  { en: 'View Receipt', id: 'Lihat Struk', ko: '영수증 보기' },
  { en: 'Submit Claim', id: 'Kirim Klaim', ko: '청구 제출' },
  { en: 'Overall Fleet Live Map', id: 'Peta Live Seluruh Armada', ko: '전체 차량 실시간 관제 지도' },
  { en: 'Live Vehicle Status Directory', id: 'Direktori Status Kendaraan Live', ko: '실시간 차량 상태 목록' },
  { en: 'Register New Vehicle', id: 'Daftarkan Kendaraan Baru', ko: '신규 차량 등록' },
  { en: 'Add Vehicle', id: 'Tambah Kendaraan', ko: '차량 추가' },
  { en: 'Register / Update Driver Profile & Group', id: 'Daftarkan / Perbarui Profil & Grup Driver', ko: '기사 프로필 및 그룹 등록/수정' },
  { en: 'Save Driver', id: 'Simpan Driver', ko: '기사 저장' },
  { en: 'Add Group', id: 'Tambah Grup', ko: '그룹 추가' },
  { en: 'Gasoline Fuel Records (Litres)', id: 'Catatan BBM Bensin (Liter)', ko: '가솔린 주유 기록 (리터)' },
  { en: 'EV Charging Records (kWh)', id: 'Catatan Pengisian EV (kWh)', ko: '전기차 충전 기록 (kWh)' },
  { en: 'Maintenance Schedule', id: 'Jadwal Perawatan', ko: '정비 일정' },
  { en: 'Document Vault', id: 'Penyimpanan Dokumen', ko: '문서 보관함' },
  { en: 'Usage Analytics & Executive Briefing', id: 'Analitik Penggunaan & Laporan Eksekutif', ko: '운행 통계 및 임원 브리핑' },
  { en: 'Open Executive Report (PDF/Print)', id: 'Buka Laporan Eksekutif (PDF/Cetak)', ko: '임원 보고서 열기 (PDF/인쇄)' },
  { en: 'Print Executive Briefing', id: 'Cetak Laporan Eksekutif', ko: '임원 브리핑 인쇄' },
  { en: 'Vehicle Usage & Cost Breakdown (IDR)', id: 'Rincian Penggunaan & Biaya Kendaraan (IDR)', ko: '차량별 운행 및 비용 내역 (IDR)' },
  { en: 'Driver Operational Usage Summary', id: 'Ringkasan Penggunaan Operasional Driver', ko: '기사별 운행 요약' },
  { en: 'Group Order', id: 'Pesanan Grup', ko: '그룹 배차' },
  { en: 'Work Trip', id: 'Perjalanan Dinas', ko: '업무 운행' },
  { en: 'Call', id: 'Telepon', ko: '전화' },
  { en: 'Share', id: 'Bagikan', ko: '공유' },
  { en: 'Instant', id: 'Langsung', ko: '즉시' },
  { en: 'Scheduled', id: 'Terjadwal', ko: '예약됨' },
  { en: 'Booking History', id: 'Riwayat Pesanan', ko: '예약 내역' },
  { en: 'Stage 1/2: Awaiting Fleet PIC Consent', id: 'Tahap 1/2: Menunggu Persetujuan PIC Fleet', ko: '1/2단계: 차량 담당자 동의 대기' },
  { en: 'Stage 2/2: Fleet PIC Consented', id: 'Tahap 2/2: PIC Fleet Setuju', ko: '2/2단계: 차량 담당자 동의 완료' },
  { en: 'Awaiting Head of WS', id: 'Menunggu Head of WS', ko: 'WS 부서장 승인 대기' },
  { en: 'Stage 2/2: Fleet PIC Consented • Awaiting Head of WS', id: 'Tahap 2/2: PIC Fleet Setuju • Menunggu Head of WS', ko: '2/2단계: 차량 담당자 동의 완료 • WS 부서장 승인 대기' },
  { en: 'Internal Work Fleet • Driver Included', id: 'Armada Dinas Internal • Termasuk Driver', ko: '사내 업무용 차량 • 전담 기사 포함' },
  { en: 'Driver included', id: 'Termasuk Driver', ko: '전담 기사 포함' },
  { en: 'Round Trip', id: 'Pulang Pergi (Round Trip)', ko: '왕복 운행' },
  { en: 'Standard Trip', id: 'Perjalanan Standar', ko: '일반 편도 운행' },
  { en: 'Full Day', id: 'Seharian Penuh (Full Day)', ko: '전일 대절 (Full Day)' },
  { en: 'Trip Category', id: 'Kategori Perjalanan', ko: '운행 유형' },
  { en: 'Departure & Return Time', id: 'Waktu Berangkat & Kembali', ko: '출발 및 복귀 시간' },
  { en: 'Passengers Name (1, 2, 3...)', id: 'Nama Penumpang (1, 2, 3...)', ko: '탑승자 이름 (1, 2, 3...)' },
  { en: 'Set Schedule (07:00 AM - 04:00 PM)', id: 'Jadwal Booking (07:00 - 16:00)', ko: '배차 시간표 (07:00 AM - 04:00 PM)' },
  { en: 'Negotiate / Hitchhike', id: 'Negosiasi / Nebeng (Hitchhike)', ko: '일정 협의 / 합승 요청' },
  { en: 'Hitchhike (Same Destination)', id: 'Nebeng / Gabung Trip (Tujuan Sama)', ko: '합승 요청 (동일 목적지)' },
  { en: 'Negotiate to Cancel', id: 'Negosiasi Batalkan / Tukar Slot', ko: '예약 양보/취소 협의' },
  { en: 'Accept Hitchhike', id: 'Terima Nebeng (Tambah Penumpang)', ko: '합승 수락 (동승자 추가)' },
  { en: 'Auto-Accepted Order', id: 'Order Otomatis Diterima', ko: '자동 수락된 배차' },
  { en: 'Back', id: 'Kembali', ko: '뒤로' },
  { en: 'Driver Schedule', id: 'Jadwal Pengemudi', ko: '기사 배차 일정' },
  { en: 'booked', id: 'dipesan', ko: '예약됨' },
  { en: 'Pool Driver', id: 'Pengemudi Pool', ko: '대기 기사' },
  { en: 'You', id: 'Anda', ko: '본인' },
  { en: 'pax', id: 'orang', ko: '명' },
  { en: 'Passengers On Board', id: 'Penumpang di Dalam Mobil', ko: '탑승자 명단' },
  { en: 'Tap a booking to see who booked the car and who is on board', id: 'Ketuk jadwal untuk melihat pemesan dan daftar penumpang', ko: '예약을 탭하여 예약자와 탑승자를 확인하세요' },
  { en: 'Previous day', id: 'Hari sebelumnya', ko: '이전 날짜' },
  { en: 'Next day', id: 'Hari berikutnya', ko: '다음 날짜' },
  { en: 'Open Approval / Dispatch', id: 'Buka Persetujuan / Dispatch', ko: '승인 / 배차 열기' },
  { en: 'Employee', id: 'Karyawan', ko: '직원' },
  { en: 'Available All Day', id: 'Tersedia Seharian', ko: '종일 이용 가능' },
  { en: 'Tap to read full message', id: 'Ketuk untuk baca selengkapnya', ko: '전체 내용을 보려면 탭하세요' },
  { en: 'Notification Details', id: 'Detail Notifikasi', ko: '알림 상세 정보' },
  { en: 'Accept & Transfer Slot', id: 'Terima & Alihkan Slot', ko: '수락 및 예약 양도' },
  { en: 'Accepted', id: 'Diterima', ko: '수락됨' },
  { en: 'added to passengers', id: 'ditambahkan ke penumpang', ko: '탑승자에 추가됨' },
  { en: 'Booking cancelled & transferred', id: 'Pesanan dibatalkan & dialihkan', ko: '예약 취소 및 양도 완료' },
  { en: 'Hitchhike accepted! Passenger added to your booking.', id: 'Nebeng diterima! Penumpang ditambahkan ke pesanan Anda.', ko: '합승이 수락되었습니다! 탑승자 명단에 추가되었습니다.' },
  { en: 'Cancellation accepted! Booking cancelled and transferred to requester', id: 'Pembatalan diterima! Pesanan dibatalkan dan dialihkan ke pemohon', ko: '취소 요청이 수락되었습니다! 예약이 취소되고 요청자에게 양도되었습니다' },
  { en: 'Hitchhike request rejected.', id: 'Permintaan nebeng ditolak.', ko: '합승 요청이 거절되었습니다.' },
  { en: 'Cancellation request rejected. Your booking remains active.', id: 'Permintaan pembatalan ditolak. Pesanan Anda tetap aktif.', ko: '취소 요청이 거절되었습니다. 기존 예약이 유지됩니다.' },
  { en: 'Active Schedule', id: 'Jadwal Aktif', ko: '현재 일정' },
  { en: 'Past & Completed (Audit)', id: 'Riwayat Selesai (Audit)', ko: '완료 및 과거 기록 (감사)' },
  { en: 'Completed & past schedule records preserved for audit review', id: 'Riwayat jadwal & perjalanan selesai tersimpan untuk tinjauan audit', ko: '감사 검토를 위해 보존된 완료 및 과거 배차 기록' },
  { en: 'Completed Trips', id: 'Perjalanan Selesai', ko: '완료된 운행' },
  { en: 'All Past (Completed/Cancelled/Rejected)', id: 'Semua Riwayat (Selesai/Batal/Ditolak)', ko: '전체 과거 기록 (완료/취소/거절)' },
  { en: 'All Records', id: 'Semua Catatan', ko: '전체 기록' },
  { en: 'All Dates', id: 'Semua Tanggal', ko: '전체 날짜' },
  { en: 'Search car, driver, booker, destination...', id: 'Cari mobil, pengemudi, pemesan, tujuan...', ko: '차량, 기사, 예약자, 목적지 검색...' },
  { en: 'No schedule audit records match this filter.', id: 'Tidak ada catatan audit jadwal yang cocok.', ko: '조건에 맞는 일정 감사 기록이 없습니다.' },
  { en: 'View Audit Record', id: 'Lihat Catatan Audit', ko: '감사 기록 보기' },
  { en: 'Past & Completed Schedule Records (Audit)', id: 'Catatan Jadwal & Perjalanan Selesai (Audit)', ko: '완료 및 과거 배차 기록 (감사)' },
  { en: 'Review completed bookings, passengers, routes, odometer readings, and approval decisions.', id: 'Tinjau pesanan selesai, penumpang, rute, odometer, dan keputusan persetujuan.', ko: '완료된 예약, 탑승자, 경로, 주행거리계 및 승인 내역을 검토합니다.' },
  { en: 'Open Full Schedule Audit', id: 'Buka Audit Jadwal Lengkap', ko: '전체 일정 감사 열기' },
  { en: 'No completed or past bookings recorded yet.', id: 'Belum ada catatan pesanan selesai atau lampau.', ko: '아직 완료되거나 지난 예약 기록이 없습니다.' },
  { en: 'Schedule Audit Record', id: 'Catatan Audit Jadwal', ko: '일정 감사 기록' },
  { en: 'Booking Audit', id: 'Audit Pemesanan', ko: '예약 감사' },
  { en: 'Booker', id: 'Pemesan', ko: '예약자' },
  { en: 'Actual Trip Time', id: 'Waktu Perjalanan Aktual', ko: '실제 운행 시간' },
  { en: 'Odometer & Distance', id: 'Odometer & Jarak Tempuh', ko: '주행거리계 및 이동 거리' },
  { en: 'Cancellation Reason', id: 'Alasan Pembatalan', ko: '취소 사유' },
  { en: 'Approval History', id: 'Riwayat Persetujuan', ko: '승인 이력' },
  { en: 'Hitchhike Passenger(s)', id: 'Penumpang Nebeng', ko: '합승 탑승자' },
  { en: 'Seats', id: 'Kursi', ko: '좌석' },
  { en: 'left', id: 'tersisa', ko: '남음' },
  { en: 'This vehicle is full. No remaining seats available for hitchhike.', id: 'Mobil ini sudah penuh. Tidak ada kursi tersisa untuk nebeng.', ko: '이 차량은 만석입니다. 합승 가능한 좌석이 없습니다.' },
  { en: 'Your name (Passenger 1)', id: 'Nama Anda (Penumpang 1)', ko: '본인 이름 (탑승자 1)' },
  { en: 'Additional passenger', id: 'Penumpang tambahan', ko: '추가 탑승자' },
  { en: 'Add Another Person', id: 'Tambah Orang Lain', ko: '동승자 추가' },
  { en: 'Car seat limit reached', id: 'Batas kursi mobil tercapai', ko: '차량 좌석 한도 도달' },
  { en: 'Your Passenger(s) After Switch', id: 'Daftar Penumpang Anda Setelah Dialihkan', ko: '예약 양도 후 탑승자 명단' },

  // Complete UI Coverage — Approval Lock, Executive Modals, Map Pin, Schedule, Driver, Admin & Reports
  { en: 'Booking cancelled and vehicle/driver slot released.', id: 'Pemesanan dibatalkan dan slot kendaraan/pengemudi telah dibuka kembali.', ko: '예약이 취소되었으며 차량/기사 일정이 해제되었습니다.' },
  { en: 'Boarding confirmed! Auto-cancellation timer stopped and driver notified.', id: 'Keberangkatan dikonfirmasi! Timer pembatalan otomatis dihentikan dan driver telah diberitahu.', ko: '탑승이 확인되었습니다! 자동 취소 타이머가 중지되었으며 기사에게 알림이 전송되었습니다.' },
  { en: 'Booking Approval', id: 'Persetujuan Pemesanan', ko: '예약 승인' },
  { en: 'Urgent Booking (< 2h)', id: 'Pemesanan Mendesak (< 2 jam)', ko: '긴급 예약 (2시간 미만)' },
  { en: 'Fleet PIC', id: 'PIC Armada', ko: '차량 담당자' },
  { en: 'Pending', id: 'Menunggu', ko: '대기 중' },
  { en: 'Ready', id: 'Siap', ko: '준비됨' },
  { en: 'Head of WS', id: 'Kepala WS', ko: 'WS 부서장' },
  { en: 'Waiting Step 1', id: 'Menunggu Tahap 1', ko: '1단계 대기 중' },
  { en: 'Assigned Driver', id: 'Pengemudi Ditugaskan', ko: '배정된 기사' },
  { en: 'Booking is approved and locked. Cannot be edited or rejected; only the requester can cancel this booking.', id: 'Pemesanan telah disetujui dan dikunci. Tidak dapat diubah atau ditolak; hanya pemesan yang dapat membatalkan pesanan ini.', ko: '예약이 승인되어 잠겼습니다. 수정하거나 거절할 수 없으며 예약자만 취소할 수 있습니다.' },
  { en: 'Assigned Driver & Vehicle', id: 'Pengemudi & Kendaraan Ditugaskan', ko: '배정된 기사 및 차량' },
  { en: 'Locked by Fleet PIC', id: 'Dikunci oleh PIC Armada', ko: '차량 담당자에 의해 잠김' },
  { en: 'FLEET PIC APPROVED', id: 'DISETUJUI PIC ARMADA', ko: '차량 담당자 승인됨' },
  { en: 'Approved by Fleet PIC — cannot be rejected or edited. Only the requester can cancel this booking.', id: 'Telah disetujui PIC Armada — tidak dapat ditolak atau diubah. Hanya pemesan yang dapat membatalkan pesanan ini.', ko: '차량 담당자 승인 완료 — 거절하거나 수정할 수 없습니다. 예약자만 취소할 수 있습니다.' },
  { en: 'Final Approve', id: 'Persetujuan Akhir', ko: '최종 승인' },
  { en: 'Checking...', id: 'Memeriksa...', ko: '확인 중...' },
  { en: 'Paired Vehicle', id: 'Kendaraan Terpasang', ko: '연결된 차량' },
  { en: 'Auto-paired', id: 'Terpasang otomatis', ko: '자동 연결' },
  { en: 'Vehicle', id: 'Kendaraan', ko: '차량' },
  { en: 'Note', id: 'Catatan', ko: '메모' },
  { en: 'required if rejecting', id: 'wajib jika menolak', ko: '거절 시 필수' },
  { en: 'Optional approval note or rejection reason...', id: 'Catatan persetujuan opsional atau alasan penolakan...', ko: '승인 메모(선택) 또는 거절 사유...' },
  { en: 'Approve (Admin)', id: 'Setujui (Admin)', ko: '승인 (관리자)' },
  { en: 'Approve & Assign', id: 'Setujui & Tugaskan', ko: '승인 및 배정' },
  { en: 'Await Fleet PIC', id: 'Menunggu PIC Armada', ko: '차량 담당자 대기' },
  { en: 'Approve & Dispatch', id: 'Setujui & Berangkatkan', ko: '승인 및 배차' },
  { en: 'Upload Expense Receipt', id: 'Unggah Struk Pengeluaran', ko: '경비 영수증 업로드' },
  { en: 'Claim reimbursement for operational car expenses', id: 'Ajukan penggantian biaya operasional kendaraan', ko: '운행 차량 경비 정산 청구' },
  { en: 'Cash parking & toll expenses deduct from Petty Cash and are replenished upon approval.', id: 'Biaya parkir & tol tunai memotong Kas Kecil dan diisi ulang setelah disetujui.', ko: '현금 주차 및 통행료는 소액 현금에서 차감되며 승인 시 보충됩니다.' },
  { en: 'Expense receipt saved & Petty Cash claim submitted for reimbursement approval!', id: 'Struk pengeluaran disimpan & klaim Kas Kecil diajukan untuk persetujuan!', ko: '영수증이 저장되었으며 소액 현금 정산 청구가 제출되었습니다!' },
  { en: 'Assigned Driver & Operational Vehicle (Auto-Filled)', id: 'Pengemudi & Kendaraan Operasional (Terisi Otomatis)', ko: '배정된 기사 및 운행 차량 (자동 입력)' },
  { en: 'Operational Vehicle', id: 'Kendaraan Operasional', ko: '운행 차량' },
  { en: 'Driver', id: 'Pengemudi', ko: '기사' },
  { en: 'Locked to your driver account to prevent mixed claims', id: 'Dikunci ke akun pengemudi Anda agar klaim tidak tercampur', ko: '청구 혼선을 방지하기 위해 기사 계정에 고정됨' },
  { en: 'Charging (EV)', id: 'Pengisian Daya (EV)', ko: '충전 (EV)' },
  { en: 'Payment Source (Petty Cash Reimbursement)', id: 'Sumber Pembayaran (Reimbursement Kas Kecil)', ko: '결제 수단 (소액 현금 정산)' },
  { en: 'Personal Cash Advance', id: 'Talangan Pribadi', ko: '개인 선결제' },
  { en: 'Amount (Rp)', id: 'Jumlah (Rp)', ko: '금액 (Rp)' },
  { en: 'Description / Location', id: 'Deskripsi / Lokasi', ko: '내용 / 위치' },
  { en: 'Receipt Photo / Document', id: 'Foto Struk / Dokumen', ko: '영수증 사진 / 문서' },
  { en: 'Verified & Ready', id: 'Terverifikasi & Siap', ko: '확인됨 및 준비 완료' },
  { en: 'Take a photo of the receipt or attach PDF slip. Stored securely in database.', id: 'Ambil foto struk atau lampirkan slip PDF. Tersimpan aman di database.', ko: '영수증 사진을 촬영하거나 PDF를 첨부하세요. 데이터베이스에 안전하게 저장됩니다.' },
  { en: 'Please review your departure schedule and details before submitting', id: 'Harap tinjau jadwal keberangkatan dan detail Anda sebelum mengirim', ko: '제출하기 전에 출발 일정과 세부 정보를 확인해 주세요' },
  { en: 'Urgent (< 2h)', id: 'Mendesak (< 2 jam)', ko: '긴급 (2시간 미만)' },
  { en: 'Standard (+2h)', id: 'Standar (+2 jam)', ko: '일반 (+2시간)' },
  { en: 'Urgent Short-Notice Departure Reminder', id: 'Pengingat Keberangkatan Mendesak', ko: '긴급 단기 출발 알림' },
  { en: 'Default booking is 2 hours from current time. You selected an urgent departure in', id: 'Pemesanan standar adalah 2 jam dari waktu sekarang. Anda memilih keberangkatan mendesak dalam', ko: '기본 예약은 현재 시간으로부터 2시간 후입니다. 선택한 긴급 출발 시간:' },
  { en: 'This requires Stage 1 Fleet Operation PIC consent followed by Stage 2 Head Of WS approval.', id: 'Ini memerlukan persetujuan Tahap 1 PIC Operasional Armada diikuti persetujuan Tahap 2 Kepala WS.', ko: '1단계 차량 운영 담당자 동의 후 2단계 WS 부서장 승인이 필요합니다.' },
  { en: 'Urgent Reason', id: 'Alasan Mendesak', ko: '긴급 사유' },
  { en: 'Scheduled 2+ Hours in Advance (Standard Policy)', id: 'Dijadwalkan 2+ Jam Sebelumnya (Kebijakan Standar)', ko: '2시간 이상 사전 예약 (표준 정책)' },
  { en: 'Your booking is automatically set for 2+ hours from now. Need to depart urgently sooner than 2 hours? Tap "Change Schedule Time" below.', id: 'Pemesanan Anda otomatis diatur 2+ jam dari sekarang. Perlu berangkat mendesak kurang dari 2 jam? Ketuk "Ubah Waktu Jadwal" di bawah.', ko: '예약이 현재 시간보다 2시간 이상 후로 자동 설정되었습니다. 2시간 이내에 긴급 출발이 필요하면 아래 "일정 시간 변경"을 누르세요.' },
  { en: 'Departure', id: 'Keberangkatan', ko: '출발' },
  { en: 'Return', id: 'Kembali', ko: '복귀' },
  { en: 'Route', id: 'Rute', ko: '경로' },
  { en: 'Boarding & No-Show Policy', id: 'Kebijakan Boarding & No-Show', ko: '탑승 및 노쇼 정책' },
  { en: 'You will receive constant reminders starting 10 minutes before departure. If you do not show up or confirm boarding within 20 minutes after departure time, the booking will be automatically cancelled and the vehicle slot freed.', id: 'Anda akan menerima pengingat mulai 10 menit sebelum keberangkatan. Jika tidak hadir atau mengonfirmasi boarding dalam 20 menit setelah waktu keberangkatan, pemesanan otomatis dibatalkan dan slot kendaraan dilepas.', ko: '출발 10분 전부터 지속적으로 알림이 발송됩니다. 출발 시간 후 20분 이내에 탑승 확인을 하지 않으면 예약이 자동 취소되고 차량 슬롯이 해제됩니다.' },
  { en: 'Change Schedule Time', id: 'Ubah Waktu Jadwal', ko: '일정 시간 변경' },
  { en: 'Back to Summary', id: 'Kembali ke Ringkasan', ko: '요약으로 돌아가기' },
  { en: 'Weekly Summary Report • Friday Sign-Off', id: 'Laporan Ringkasan Mingguan • Persetujuan Jumat', ko: '주간 요약 보고서 • 금요일 승인' },
  { en: 'Monthly Summary Report • End of Month Sign-Off', id: 'Laporan Ringkasan Bulanan • Persetujuan Akhir Bulan', ko: '월간 요약 보고서 • 월말 승인' },
  { en: 'Digital approval required from Fleet Manager & Head of WS.', id: 'Persetujuan digital diperlukan dari Manajer Armada & Kepala WS.', ko: '차량 관리자 및 WS 부서장의 디지털 승인이 필요합니다.' },
  { en: 'Completed Trips', id: 'Perjalanan Selesai', ko: '완료된 운행' },
  { en: 'Total Cost (IDR)', id: 'Total Biaya (IDR)', ko: '총 비용 (IDR)' },
  { en: 'Fleet & Drivers', id: 'Armada & Pengemudi', ko: '차량 및 기사' },
  { en: 'Digital Approval Signatures', id: 'Tanda Tangan Persetujuan Digital', ko: '디지털 승인 서명' },
  { en: 'Digital Approval Notes (Optional)', id: 'Catatan Persetujuan Digital (Opsional)', ko: '디지털 승인 메모 (선택)' },
  { en: 'e.g., Verified weekly mileage and operational receipts', id: 'mis., Jarak tempuh mingguan dan struk operasional telah diverifikasi', ko: '예: 주간 주행 거리 및 운행 영수증 확인 완료' },
  { en: 'Re-Sign Digitally', id: 'Tanda Tangan Ulang Digital', ko: '디지털 재서명' },
  { en: 'Approve Report Digitally', id: 'Setujui Laporan Secara Digital', ko: '보고서 디지털 승인' },
  { en: 'Review Later', id: 'Tinjau Nanti', ko: '나중에 검토' },
  { en: 'View Details', id: 'Lihat Detail', ko: '상세 보기' },
  { en: 'Replenished to Petty Cash', id: 'Diisi Ulang ke Kas Kecil', ko: '소액 현금 보충 완료' },
  { en: 'Digital Report Approvals (Weekly Friday & End of Month)', id: 'Persetujuan Laporan Digital (Jumat Mingguan & Akhir Bulan)', ko: '디지털 보고서 승인 (매주 금요일 및 월말)' },
  { en: 'Auto-prompts Fleet Manager & Head of WS every Friday and End of Month for digital sign-off.', id: 'Otomatis mengingatkan Manajer Armada & Kepala WS setiap Jumat dan Akhir Bulan untuk tanda tangan digital.', ko: '매주 금요일 및 월말에 차량 관리자와 WS 부서장에게 디지털 서명을 자동 요청합니다.' },
  { en: 'No periodic summary reports generated yet.', id: 'Belum ada laporan ringkasan berkala yang dibuat.', ko: '아직 생성된 정기 요약 보고서가 없습니다.' },
  { en: 'Approve Digitally', id: 'Setujui Digital', ko: '디지털 승인' },
  { en: 'Review / Update Signature', id: 'Tinjau / Perbarui Tanda Tangan', ko: '서명 검토 / 업데이트' },
  { en: 'Continue to Trip Form', id: 'Lanjut ke Formulir Perjalanan', ko: '예약 양식으로 계속' },
  { en: 'Submit Trip Request', id: 'Kirim Permintaan Perjalanan', ko: '운행 요청 제출' },
  { en: 'Car assigned by Fleet Manager', id: 'Mobil ditugaskan oleh Manajer Armada', ko: '차량 관리자가 차량 배정' },
  { en: 'Trip Purpose is mandatory.', id: 'Tujuan Perjalanan wajib diisi.', ko: '운행 목적은 필수 항목입니다.' },
  { en: 'Passenger data is mandatory.', id: 'Data penumpang wajib diisi.', ko: '탑승자 정보는 필수 항목입니다.' },
  { en: 'Back to Full Map', id: 'Kembali ke Peta Penuh', ko: '전체 지도로 돌아가기' },
  { en: 'Trips', id: 'Perjalanan', ko: '운행' },
  { en: 'No trips scheduled for you today. On standby.', id: 'Tidak ada perjalanan terjadwal untuk Anda hari ini. Sedang siaga.', ko: '오늘 예정된 운행이 없습니다. 대기 중입니다.' },
  { en: 'Online & Ready for Duty', id: 'Online & Siap Bertugas', ko: '온라인 및 운행 대기 중' },
  { en: 'Automatically ready when Online is active', id: 'Otomatis siap saat status Online aktif', ko: '온라인 활성화 시 자동으로 대기 상태 전환' },
  { en: 'Tap Online to automatically go on duty', id: 'Ketuk Online untuk otomatis mulai bertugas', ko: '온라인을 눌러 자동으로 운행 시작' },
  { en: 'You are now Online and automatically Ready for Duty!', id: 'Anda sekarang Online dan otomatis Siap Bertugas!', ko: '온라인 상태가 되었으며 자동으로 운행 대기 중입니다!' },
  { en: 'Trip in Progress', id: 'Perjalanan Berlangsung', ko: '운행 진행 중' },
  { en: 'Take odometer photo & type reading to start', id: 'Ambil foto odometer & ketik angkanya untuk memulai', ko: '운행 시작을 위해 주행거리계 사진을 찍고 수치를 입력하세요' },
  { en: 'Photo required for verification', id: 'Foto wajib untuk verifikasi', ko: '확인용 사진 필수' },
  { en: 'Odometer photo verified', id: 'Foto odometer terverifikasi', ko: '주행거리계 사진 확인됨' },
  { en: 'Mandatory: Driver must take a photo of the odometer before starting the trip.', id: 'Wajib: Pengemudi harus mengambil foto odometer sebelum memulai perjalanan.', ko: '필수: 기사는 운행 시작 전 주행거리계 사진을 촬영해야 합니다.' },
  { en: 'Odometer photo & manual reading verified, trip started!', id: 'Foto & angka odometer terverifikasi, perjalanan dimulai!', ko: '주행거리계 사진 및 수치가 확인되어 운행이 시작되었습니다!' },
  { en: 'Photo required to verify odometer', id: 'Foto wajib untuk verifikasi odometer', ko: '주행거리계 확인용 사진 필수' },
  { en: 'End photo verified', id: 'Foto akhir terverifikasi', ko: '종료 사진 확인됨' },
  { en: 'Mandatory: Driver must take a photo of the odometer upon trip completion.', id: 'Wajib: Pengemudi harus mengambil foto odometer saat menyelesaikan perjalanan.', ko: '필수: 기사는 운행 완료 시 주행거리계 사진을 촬영해야 합니다.' },
  { en: 'Trip completed, odometer photo and manual reading verified!', id: 'Perjalanan selesai, foto & angka odometer terverifikasi!', ko: '운행 완료, 주행거리계 사진 및 수치가 확인되었습니다!' },
  { en: 'Petty Cash Wallet', id: 'Dompet Kas Kecil', ko: '소액 현금 지갑' },
  { en: 'Parking & Operational Cash', id: 'Kas Parkir & Operasional', ko: '주차 및 운행 현금' },
  { en: 'Deducted on cash parking/expense claims & replenished when Admin approves', id: 'Dipotong saat klaim parkir/biaya tunai & diisi ulang saat Admin menyetujui', ko: '현금 주차/경비 청구 시 차감되며 관리자 승인 시 보충됨' },
  { en: 'Petty Cash', id: 'Kas Kecil', ko: '소액 현금' },
  { en: 'Receipt claim', id: 'Klaim struk', ko: '영수증 청구' },
  { en: 'Remove Receipt Photo', id: 'Hapus Foto Struk', ko: '영수증 사진 삭제' },
  { en: 'Receipt photo removed.', id: 'Foto struk telah dihapus.', ko: '영수증 사진이 삭제되었습니다.' },
  { en: 'Remove Receipt', id: 'Hapus Struk', ko: '영수증 삭제' },
  { en: 'Reimbursement claim removed.', id: 'Klaim penggantian biaya telah dihapus.', ko: '정산 청구가 삭제되었습니다.' },
  { en: 'Start Odometer Photo', id: 'Foto Odometer Awal', ko: '출발 주행거리계 사진' },
  { en: 'End Odometer Photo', id: 'Foto Odometer Akhir', ko: '종료 주행거리계 사진' },
  { en: 'No description', id: 'Tanpa deskripsi', ko: '설명 없음' },
  { en: 'Booking details copied & opened WhatsApp to share with passenger!', id: 'Detail pemesanan disalin & WhatsApp dibuka untuk dibagikan ke penumpang!', ko: '예약 내역이 복사되었으며 탑승자에게 공유할 WhatsApp이 열렸습니다!' },
  { en: 'Share to Passenger (WhatsApp)', id: 'Bagikan ke Penumpang (WhatsApp)', ko: '탑승자에게 공유 (WhatsApp)' },
  { en: 'Driver profile photo updated successfully!', id: 'Foto profil pengemudi berhasil diperbarui!', ko: '기사 프로필 사진이 업데이트되었습니다!' },
  { en: 'Edit Profile & Nickname', id: 'Ubah Profil & Nama Panggilan', ko: '프로필 및 이름 편집' },
  { en: 'Update contact phone or nickname', id: 'Perbarui nomor telepon atau nama panggilan', ko: '연락처 또는 이름 업데이트' },
  { en: 'Sign out of your driver session', id: 'Keluar dari sesi pengemudi Anda', ko: '기사 세션에서 로그아웃' },
  { en: 'In Trip', id: 'Dalam Perjalanan', ko: '운행 중' },
  { en: 'Pickup spot', id: 'Titik jemput', ko: '픽업 지점' },
  { en: 'Trip Category, Time & Booking Form', id: 'Kategori, Waktu & Form Pemesanan', ko: '운행 유형, 시간 및 예약 양식' },
  { en: 'Depart & return', id: 'Berangkat & kembali', ko: '출발 및 복귀' },
  { en: 'Set Time', id: 'Atur Waktu', ko: '시간 설정' },
  { en: 'Return Pick-Up Time *', id: 'Waktu Penjemputan Kembali *', ko: '복귀 픽업 시간 *' },
  { en: 'Example: Cikarang Plant Visit, Client Meeting...', id: 'Contoh: Kunjungan Pabrik Cikarang, Rapat Klien...', ko: '예: 치카랑 공장 방문, 고객 미팅...' },
  { en: 'Vehicle & Driver Assigned by Fleet Manager', id: 'Kendaraan & Pengemudi Ditugaskan Manajer Armada', ko: '차량 관리자가 차량 및 기사 배정' },
  { en: 'You do not need to pick a car. When approving your request, Fleet Manager will assign an available company car & driver for your schedule.', id: 'Anda tidak perlu memilih mobil. Saat menyetujui permintaan Anda, Manajer Armada akan menugaskan mobil dinas & pengemudi yang tersedia.', ko: '차량을 직접 선택할 필요가 없습니다. 요청 승인 시 차량 관리자가 이용 가능한 회사 차량과 기사를 배정합니다.' },
  { en: 'Add pickup instructions for driver', id: 'Tambah instruksi penjemputan untuk pengemudi', ko: '기사에게 전달할 픽업 안내 추가' },
  { en: 'Auto-assign', id: 'Tugaskan otomatis', ko: '자동 배정' },
  { en: 'Step 2 of 2', id: 'Tahap 2 dari 2', ko: '2단계 중 2단계' },
  { en: 'Step 1 of 2', id: 'Tahap 1 dari 2', ko: '2단계 중 1단계' },
  { en: 'Awaiting Fleet PIC', id: 'Menunggu PIC Armada', ko: '차량 담당자 대기 중' },
  { en: 'Request Submitted', id: 'Permintaan Terkirim', ko: '요청 제출됨' },
  { en: 'Schedule reserved', id: 'Jadwal dipesan', ko: '일정 예약됨' },
  { en: 'Authorized by Admin', id: 'Disahkan oleh Admin', ko: '관리자 승인 완료' },
  { en: 'Fleet PIC & Head of WS', id: 'PIC Armada & Kepala WS', ko: '차량 담당자 및 WS 부서장' },
  { en: 'Driver Assigned', id: 'Pengemudi Ditugaskan', ko: '기사 배정됨' },
  { en: 'Ready for departure', id: 'Siap berangkat', ko: '출발 준비 완료' },
  { en: '1. Fleet PIC', id: '1. PIC Armada', ko: '1. 차량 담당자' },
  { en: 'Approved & driver paired', id: 'Disetujui & pengemudi dipasangkan', ko: '승인 및 기사 배정 완료' },
  { en: 'Pending review', id: 'Menunggu tinjauan', ko: '검토 대기 중' },
  { en: '2. Head of WS', id: '2. Kepala WS', ko: '2. WS 부서장' },
  { en: 'Pending final sign-off', id: 'Menunggu persetujuan akhir', ko: '최종 승인 대기 중' },
  { en: 'Fleet Review', id: 'Tinjauan Armada', ko: '차량 검토' },
  { en: 'Assigning driver & vehicle', id: 'Menugaskan pengemudi & kendaraan', ko: '기사 및 차량 배정 중' },
  { en: 'View Driver & Trip', id: 'Lihat Pengemudi & Perjalanan', ko: '기사 및 운행 보기' },
  { en: 'Confirm Boarding', id: 'Konfirmasi Naik Mobil', ko: '탑승 확인' },
  { en: 'Back to Home', id: 'Kembali ke Beranda', ko: '홈으로 돌아가기' },
  { en: 'Trip status synced.', id: 'Status perjalanan disinkronkan.', ko: '운행 상태가 동기화되었습니다.' },
  { en: 'Refresh', id: 'Segarkan', ko: '새로고침' },
  { en: 'Driver En Route', id: 'Pengemudi Dalam Perjalanan', ko: '기사 이동 중' },
  { en: 'Booking Confirmed', id: 'Pemesanan Dikonfirmasi', ko: '예약 확정됨' },
  { en: 'Live Trip GPS', id: 'GPS Perjalanan Langsung', ko: '실시간 운행 GPS' },
  { en: 'Driver Pickup ETA', id: 'Estimasi Kedatangan Pengemudi', ko: '기사 도착 예정 시간' },
  { en: 'Connecting to driver GPS...', id: 'Menghubungkan ke GPS pengemudi...', ko: '기사 GPS 연결 중...' },
  { en: 'Live driver GPS & ETA active 10m before departure', id: 'GPS & ETA pengemudi aktif 10 menit sebelum keberangkatan', ko: '출발 10분 전부터 실시간 기사 GPS 및 도착 예정 시간 활성화' },
  { en: 'Assigned Company Driver', id: 'Pengemudi Perusahaan Ditugaskan', ko: '배정된 사내 기사' },
  { en: "Let's start work!", id: 'Ayo mulai bertugas!', ko: '운행을 시작해 볼까요!' },
  { en: 'Please do not close or leave the app until it finishes.', id: 'Mohon jangan menutup atau meninggalkan aplikasi hingga selesai.', ko: '완료될 때까지 앱을 닫거나 나가지 마세요.' },
  { en: 'Driver Status', id: 'Status Pengemudi', ko: '기사 상태' },
  { en: 'Dispatch Acceptance', id: 'Penerimaan Disposisi', ko: '배차 수락' },
  { en: 'Trip Completion', id: 'Penyelesaian Perjalanan', ko: '운행 완료' },
  { en: 'Details', id: 'Detail', ko: '상세' },
  { en: 'Active Dispatches', id: 'Disposisi Aktif', ko: '진행 중인 배차' },
  { en: 'Open', id: 'Buka', ko: '열기' },
  { en: 'View your assigned shift & bookings', id: 'Lihat jadwal shift & pemesanan Anda', ko: '배정된 근무 일정 및 예약 보기' },
  { en: 'Trip Log & Petty Cash', id: 'Riwayat Perjalanan & Kas Kecil', ko: '운행 기록 및 소액 현금' },
  { en: 'Fuel, toll & parking receipts', id: 'Struk BBM, tol & parkir', ko: '주유, 통행료 및 주차 영수증' },
  { en: 'View', id: 'Lihat', ko: '보기' },
  { en: 'Appearance & Language', id: 'Tampilan & Bahasa', ko: '화면 및 언어' },
  { en: 'Back to Home App', id: 'Kembali ke Beranda Aplikasi', ko: '홈 앱으로 돌아가기' },
  { en: 'Collapse container to view full map', id: 'Tutup panel untuk melihat peta penuh', ko: '전체 지도를 보려면 패널 접기' },
  { en: 'Pickup location', id: 'Lokasi penjemputan', ko: '출발지' },
  { en: 'Clear pickup', id: 'Hapus titik jemput', ko: '출발지 지우기' },
  { en: 'Destination location', id: 'Lokasi tujuan', ko: '도착지' },
  { en: 'Clear destination', id: 'Hapus tujuan', ko: '도착지 지우기' },
  { en: 'Back to Search', id: 'Kembali ke Pencarian', ko: '검색으로 돌아가기' },
  { en: 'Pickup Point', id: 'Titik Jemput', ko: '출발지' },
  { en: 'Pinning Pickup Point (Drag or tap map)', id: 'Tandai Titik Jemput (Geser atau ketuk peta)', ko: '출발지 지정 중 (지도 드래그 또는 탭)' },
  { en: 'Pinning Destination (Drag or tap map)', id: 'Tandai Tujuan (Geser atau ketuk peta)', ko: '목적지 지정 중 (지도 드래그 또는 탭)' },
  { en: 'View Map Path', id: 'Lihat Rute Peta', ko: '지도 경로 보기' },
  { en: 'Show List', id: 'Lihat Daftar', ko: '목록 보기' },
  { en: 'Show Form', id: 'Lihat Formulir', ko: '양식 보기' },
  { en: 'Calculating route path & ETA...', id: 'Menghitung jalur rute & ETA...', ko: '경로 및 도착 예정 시간 계산 중...' },
  { en: 'Calculating street route...', id: 'Menghitung rute jalan...', ko: '도로 경로 계산 중...' },
  { en: 'Pan map to resolve street address...', id: 'Geser peta untuk memuat alamat jalan...', ko: '지도를 이동하여 주소를 확인하세요...' },
  { en: 'Select a lettered gate or lobby spot for faster driver rendezvous', id: 'Pilih gerbang atau lobi agar pengemudi lebih mudah menjemput Anda', ko: '빠른 기사 만남을 위해 게이트 또는 로비 지점을 선택하세요' },
  { en: 'Main Lobby / Drop-Off Entrance', id: 'Lobi Utama / Pintu Masuk Drop-Off', ko: '메인 로비 / 승하차장 입구' },
  { en: 'Use exact text you entered instead of suggested result', id: 'Gunakan teks persis yang Anda ketik daripada hasil saran', ko: '추천 결과 대신 입력한 주소 그대로 사용' },
  { en: 'Select this location directly or refine coordinates using Select via map', id: 'Pilih lokasi ini langsung atau sesuaikan titik lewat Pilih di peta', ko: '이 위치를 바로 선택하거나 지도에서 선택으로 좌표를 조정하세요' },
  { en: 'No exact map match returned above. Tap your typed address above to use it, or tap Select via map to pin manually.', id: 'Tidak ada hasil peta yang persis sama. Ketuk alamat yang diketik di atas atau ketuk Pilih lewat peta untuk menandai manual.', ko: '일치하는 지도 결과가 없습니다. 위 입력 주소를 탭하거나 지도에서 선택을 눌러 수동으로 지정하세요.' },
  { en: 'No saved places yet. Search any Indonesian city, street, or landmark above and tap the bookmark icon to save it.', id: 'Belum ada tempat tersimpan. Cari kota, jalan, atau landmark lalu ketuk ikon bookmark untuk menyimpannya.', ko: '저장된 장소가 없습니다. 도시, 도로명 또는 장소를 검색한 후 북마크 아이콘을 눌러 저장하세요.' },
  { en: 'Type at least 2 characters to search any city, district, landmark, or address across Indonesia.', id: 'Ketik minimal 2 huruf untuk mencari kota, kecamatan, gedung, atau alamat di seluruh Indonesia.', ko: '인도네시아 전역의 도시, 지역, 장소 또는 주소를 검색하려면 2글자 이상 입력하세요.' },
  { en: 'Head Office', id: 'Kantor Pusat', ko: '본사' },
  { en: 'SCBD Head Office', id: 'Kantor Pusat SCBD', ko: 'SCBD 본사' },
  { en: 'Airport VIP', id: 'Bandara VIP', ko: '공항 VIP' },
  { en: 'Plant 1', id: 'Pabrik 1', ko: '1공장' },
  { en: 'Plant 2', id: 'Pabrik 2', ko: '2공장' },
  { en: 'Plant 1 Sunter', id: 'Pabrik 1 Sunter', ko: '순터 1공장' },
  { en: 'Plant 2 Karawang', id: 'Pabrik 2 Karawang', ko: '카라왕 2공장' },
  { en: 'Manufacturing Plant', id: 'Pabrik Manufaktur', ko: '제조 공장' },
  { en: 'KIIC Industrial Area', id: 'Kawasan Industri KIIC', ko: 'KIIC 산업단지' },
  { en: 'Point-to-point', id: 'Sekali jalan', ko: '편도 이동' },
  { en: 'Full business day', id: 'Seharian penuh', ko: '종일 업무' },
  { en: 'PENDING_APPROVAL', id: 'Menunggu Persetujuan', ko: '승인 대기' },
  { en: 'APPROVED', id: 'Disetujui', ko: '승인됨' },
  { en: 'IN_PROGRESS', id: 'Sedang Berjalan', ko: '운행 중' },
  { en: 'COMPLETED', id: 'Selesai', ko: '완료됨' },
  { en: 'REJECTED', id: 'Ditolak', ko: '거절됨' },
  { en: 'CANCELLED', id: 'Dibatalkan', ko: '취소됨' },
  { en: 'AVAILABLE', id: 'Tersedia', ko: '이용 가능' },
  { en: 'STANDBY', id: 'Siaga', ko: '대기 중' },
  { en: 'ACTIVE', id: 'Aktif', ko: '활성' },
  { en: 'Retry', id: 'Coba Lagi', ko: '다시 시도' },
  { en: 'No available driver/vehicle pairs for this time slot. Cannot approve.', id: 'Tidak ada pasangan pengemudi/kendaraan tersedia untuk jadwal ini. Tidak dapat menyetujui.', ko: '해당 시간대에 이용 가능한 기사/차량 조합이 없어 승인할 수 없습니다.' },
  { en: 'Please select an available driver (with an available fixed car) before approving.', id: 'Pilih pengemudi yang tersedia (dengan mobil tetap yang tersedia) sebelum menyetujui.', ko: '승인 전에 이용 가능한 기사(전담 차량 포함)를 선택하세요.' },
  { en: 'Where to today?', id: 'Mau ke mana hari ini?', ko: '오늘 어디로 가시나요?' },
  { en: 'Your current pickup location', id: 'Lokasi penjemputan Anda saat ini', ko: '현재 출발지' },
  { en: 'Search for a destination', id: 'Cari lokasi tujuan', ko: '목적지 검색' },
  { en: 'Release to set pin...', id: 'Lepaskan untuk menetapkan pin...', ko: '놓아서 핀 위치 지정...' },
  { en: 'Drag OpenStreetMap to set location', id: 'Geser peta untuk mengatur lokasi', ko: '지도를 드래그하여 위치 지정' },
  { en: 'License Plate', id: 'Nomor Polisi', ko: '차량 번호판' },
  { en: 'Car Type', id: 'Tipe Mobil', ko: '차종' },
  { en: 'Make', id: 'Merek', ko: '제조사' },
  { en: 'Model', id: 'Model', ko: '모델' },
  { en: 'Operational Status', id: 'Status Operasional', ko: '운행 상태' },
  { en: 'Available (Bookable)', id: 'Tersedia (Bisa Dipesan)', ko: '이용 가능 (예약 가능)' },
  { en: 'Standby (Reserved / Executive)', id: 'Siaga (Khusus / Eksekutif)', ko: '대기 (임원/전용)' },
  { en: 'Deactivated (Temporarily Offline)', id: 'Dinonaktifkan (Offline Sementara)', ko: '비활성화 (임시 중단)' },
  { en: 'In Maintenance', id: 'Dalam Perawatan', ko: '정비 중' },
  { en: 'Retired', id: 'Tidak Beroperasi', ko: '폐차/종료' },
  { en: 'Dedicated Driver (Fixed Car Assignment)', id: 'Pengemudi Tetap (Mobil Tetap)', ko: '전담 기사 (고정 차량 배정)' },
  { en: 'No Dedicated Driver (Pool Driver)', id: 'Tanpa Pengemudi Tetap (Pool)', ko: '전담 기사 없음 (공용)' },
  { en: 'No available driver/car for this schedule', id: 'Tidak ada pengemudi/mobil tersedia untuk jadwal ini', ko: '이 일정에 이용 가능한 기사/차량이 없습니다' },
  { en: 'Location Access Required', id: 'Akses Lokasi Diperlukan', ko: '위치 권한 필요' },
  { en: 'Required before using or dispatching a company operational car', id: 'Diperlukan sebelum menggunakan atau menugaskan mobil operasional perusahaan', ko: '사내 업무용 차량을 이용하거나 배차하기 전에 필요합니다' },
  { en: 'Account Settings', id: 'Pengaturan Akun', ko: '계정 설정' },
  { en: 'Hitchhike Ride', id: 'Nebeng Perjalanan', ko: '합승 요청' },
  { en: 'Join this car (same destination)', id: 'Gabung mobil ini (tujuan sama)', ko: '이 차량에 합승 (동일 목적지)' },
  { en: 'Negotiate Cancel', id: 'Negosiasi Batal', ko: '취소 협의' },
  { en: 'Ask holder to release / swap slot', id: 'Minta pemesan melepaskan / tukar jadwal', ko: '예약자에게 슬롯 양보/변경 요청' },
  { en: 'ID & Purpose', id: 'ID & Keperluan', ko: 'ID 및 목적' },
  { en: 'Requester & Group', id: 'Pemohon & Grup', ko: '요청자 및 그룹' },
  { en: 'Window', id: 'Jadwal', ko: '시간' },
  { en: 'Vehicle & Driver', id: 'Kendaraan & Pengemudi', ko: '차량 및 기사' },
  { en: 'Status', id: 'Status', ko: '상태' },
  { en: 'Control', id: 'Kontrol', ko: '관리' },
  { en: 'Day', id: 'Hari', ko: '일간' },
  { en: 'Week', id: 'Minggu', ko: '주간' },
  { en: 'Month', id: 'Bulan', ko: '월간' },
  { en: 'All-Time', id: 'Semua Waktu', ko: '전체 기간' },
  { en: 'Overall', id: 'Keseluruhan', ko: '전체' },
  { en: 'Gasoline', id: 'Bensin', ko: '가솔린' },
  { en: 'Electric (EV)', id: 'Listrik (EV)', ko: '전기차 (EV)' },
  { en: 'Active', id: 'Aktif', ko: '활성' },
  { en: 'On Leave', id: 'Cuti', ko: '휴가' },
  { en: 'Unavailable', id: 'Tidak Tersedia', ko: '이용 불가' },
  { en: 'Google Calendar Schedule (07:00 AM – 04:00 PM):', id: 'Jadwal Kalender (07:00 – 16:00):', ko: '캘린더 일정 (07:00 AM – 04:00 PM):' },
  { en: 'Set Schedule (24 Hours)', id: 'Jadwal Booking (24 Jam)', ko: '배차 시간표 (24시간)' },
  { en: '24 Hours (00:00 – 24:00)', id: '24 Jam (00:00 – 24:00)', ko: '24시간 (00:00 – 24:00)' },
  { en: 'Google Calendar Schedule (24 Hours):', id: 'Jadwal Kalender (24 Jam):', ko: '캘린더 일정 (24시간):' },
  { en: 'UNAVAILABLE • BOOKED', id: 'TIDAK TERSEDIA • DIPESAN', ko: '예약 불가 • 예약됨' },
  { en: 'Forgot Password?', id: 'Lupa Kata Sandi?', ko: '비밀번호를 잊으셨나요?' },
  { en: 'Forgot Password', id: 'Lupa Kata Sandi', ko: '비밀번호 찾기' },
  { en: 'Request a direct password reset from the Administrator', id: 'Ajukan reset kata sandi langsung ke Administrator', ko: '관리자에게 직접 비밀번호 재설정 요청' },
  { en: 'WhatsApp / Mobile Phone Number', id: 'Nomor WhatsApp / Ponsel', ko: 'WhatsApp / 휴대폰 번호' },
  { en: 'Mandatory for account recovery & WhatsApp fleet coordination.', id: 'Wajib untuk pemulihan akun & koordinasi armada via WhatsApp.', ko: '계정 복구 및 WhatsApp 배차 연락을 위해 필수입니다.' },
  { en: 'Mandatory for account recovery, password reset via Admin WhatsApp, and ride coordination.', id: 'Wajib untuk pemulihan akun, reset kata sandi via WhatsApp Admin, dan koordinasi perjalanan.', ko: '계정 복구, 관리자 WhatsApp 비밀번호 재설정 및 운행 연락을 위해 필수입니다.' },
  { en: 'WhatsApp / phone number is mandatory (at least 8 digits) for account recovery.', id: 'Nomor WhatsApp / ponsel wajib diisi (minimal 8 digit) untuk pemulihan akun.', ko: '계정 복구를 위해 WhatsApp/휴대폰 번호(최소 8자리)가 필수입니다.' },
  { en: 'Registered WhatsApp / Phone Number', id: 'Nomor WhatsApp / Ponsel Terdaftar', ko: '등록된 WhatsApp / 휴대폰 번호' },
  { en: 'Notes for Admin (Optional)', id: 'Catatan untuk Admin (Opsional)', ko: '관리자 메모 (선택)' },
  { en: 'Request Password Reset', id: 'Ajukan Reset Kata Sandi', ko: '비밀번호 재설정 요청' },
  { en: 'Password Reset Request Sent', id: 'Permintaan Reset Kata Sandi Terkirim', ko: '비밀번호 재설정 요청 완료' },
  { en: 'Message Admin on WhatsApp (Free)', id: 'Hubungi Admin di WhatsApp (Gratis)', ko: 'WhatsApp으로 관리자 문의 (무료)' },
  { en: 'Back to Sign In', id: 'Kembali ke Halaman Masuk', ko: '로그인으로 돌아가기' },
  { en: 'Password Reset Requests', id: 'Permintaan Reset Kata Sandi', ko: '비밀번호 재설정 요청' },
  { en: 'No pending password reset requests.', id: 'Tidak ada permintaan reset kata sandi yang menunggu.', ko: '대기 중인 비밀번호 재설정 요청이 없습니다.' },
  { en: 'Reset Password', id: 'Reset Kata Sandi', ko: '비밀번호 재설정' },
  { en: 'Reset User Password', id: 'Reset Kata Sandi Pengguna', ko: '사용자 비밀번호 재설정' },
  { en: 'New Temporary Password', id: 'Kata Sandi Sementara Baru', ko: '새 임시 비밀번호' },
  { en: 'Generate', id: 'Buat Otomatis', ko: '자동 생성' },
  { en: 'Set New Password', id: 'Simpan Kata Sandi Baru', ko: '새 비밀번호 설정' },
  { en: 'Resetting...', id: 'Mereset...', ko: '재설정 중...' },
  { en: 'Password Reset Complete', id: 'Reset Kata Sandi Selesai', ko: '비밀번호 재설정 완료' },
  { en: 'Send Password via WhatsApp (Free)', id: 'Kirim Kata Sandi via WhatsApp (Gratis)', ko: 'WhatsApp으로 비밀번호 전송 (무료)' },
  { en: 'Copy', id: 'Salin', ko: '복사' },
  { en: 'Copied!', id: 'Tersalin!', ko: '복사됨!' },
  { en: 'Done', id: 'Selesai', ko: '완료' },
  { en: 'Dismiss', id: 'Abaikan', ko: '무시' },
  { en: 'WhatsApp Phone Required for Recovery', id: 'Nomor WhatsApp Wajib untuk Pemulihan Akun', ko: '계정 복구용 WhatsApp 번호 필요' },
  { en: 'Add Phone Number', id: 'Tambah Nomor HP', ko: '전화번호 추가' },
  { en: 'Transfer car slot (same or different location)', id: 'Alihkan slot mobil (lokasi sama atau berbeda)', ko: '차량 슬롯 양도 (동일 또는 다른 위치)' },
  { en: 'Location for Transferred Slot', id: 'Lokasi untuk Slot yang Dialihkan', ko: '양도받을 슬롯의 이동 경로' },
  { en: 'Same Location', id: 'Lokasi Sama', ko: '동일 위치' },
  { en: 'Different Location', id: 'Lokasi Berbeda', ko: '다른 위치' },
  { en: 'New Pickup Location', id: 'Lokasi Jemput Baru', ko: '새 픽업 위치' },
  { en: 'New Destination', id: 'Tujuan Baru', ko: '새 목적지' },
  { en: 'New Route', id: 'Rute Baru', ko: '새 경로' },
  { en: 'Trip Purpose (Optional)', id: 'Keperluan Perjalanan (Opsional)', ko: '운행 목적 (선택)' },
  { en: 'Transferred (Pending FM & HWS Approval)', id: 'Dialihkan (Menunggu Persetujuan FM & HWS)', ko: '양도됨 (FM 및 HWS 승인 대기)' },
  { en: 'Choosing Pickup', id: 'Memilih Lokasi Jemput', ko: '픽업 위치 선택 중' },
  { en: 'Choosing Destination', id: 'Memilih Tujuan', ko: '목적지 선택 중' },
  { en: 'Search or choose pickup location', id: 'Cari atau pilih lokasi jemput', ko: '픽업 위치 검색 또는 선택' },
  { en: 'Search or choose destination', id: 'Cari atau pilih tujuan', ko: '목적지 검색 또는 선택' },
  { en: 'Use Current Location', id: 'Gunakan Lokasi Saat Ini', ko: '현재 위치 사용' },
  { en: 'Quick Locations (Tap for Pickup)', id: 'Lokasi Cepat (Ketuk untuk Jemput)', ko: '빠른 위치 (픽업 선택)' },
  { en: 'Quick Locations (Tap for Destination)', id: 'Lokasi Cepat (Ketuk untuk Tujuan)', ko: '빠른 위치 (목적지 선택)' },
  { en: 'Review & Approve / Reject', id: 'Tinjau & Setujui / Tolak', ko: '검토 및 승인 / 거절' },
  { en: 'Tap to review & approve/reject', id: 'Ketuk untuk meninjau & setujui/tolak', ko: '눌러서 검토 및 승인/거절' },
  { en: 'Car Slot Transfer Approval', id: 'Persetujuan Pengalihan Slot Mobil', ko: '차량 슬롯 양도 승인' },
  { en: 'Hitchhike Request Approval', id: 'Persetujuan Permintaan Nebeng', ko: '합승 요청 승인' },
  { en: 'Approve & Transfer Slot', id: 'Setujui & Alihkan Slot', ko: '승인 및 슬롯 양도' },
  { en: 'Timeslot', id: 'Jadwal Waktu', ko: '예약 시간' },
  { en: 'New Passenger(s)', id: 'Penumpang Baru', ko: '새 탑승자' },
  { en: 'Current Holder (PIC)', id: 'Pemesan Saat Ini (PIC)', ko: '현재 예약자 (PIC)' },
  { en: 'Standard Trip', id: 'Perjalanan Standar', ko: '일반 운행' },
  { en: 'Booked Time & Duration', id: 'Waktu & Durasi Booking', ko: '예약 시간 및 기간' },
  { en: 'Choose Action', id: 'Pilih Aksi', ko: '요청 유형 선택' },
  { en: 'Hitchhike Passenger(s)', id: 'Penumpang Nebeng', ko: '합승 탑승자' },
  { en: 'Your Passenger(s) After Switch', id: 'Penumpang Anda Setelah Tukar Slot', ko: '슬롯 변경 후 탑승자' },
  { en: 'Seats', id: 'Kursi', ko: '좌석' },
  { en: 'left', id: 'tersisa', ko: '석 남음' },
  { en: 'This vehicle is full. No remaining seats available for hitchhike.', id: 'Mobil ini sudah penuh. Tidak ada sisa kursi untuk nebeng.', ko: '차량 좌석이 가득 찼습니다. 합승 가능한 남은 좌석이 없습니다.' },
  { en: 'Your name (Passenger 1)', id: 'Nama Anda (Penumpang 1)', ko: '본인 이름 (탑승자 1)' },
  { en: 'Additional passenger', id: 'Penumpang tambahan', ko: '추가 탑승자' },
  { en: 'Remove passenger', id: 'Hapus penumpang', ko: '탑승자 삭제' },
  { en: 'Add Another Person', id: 'Tambah Orang Lain', ko: '동승자 추가' },
  { en: 'Car seat limit reached', id: 'Batas kursi mobil tercapai', ko: '차량 좌석 한도에 도달했습니다' },
  { en: 'Passenger Seat Capacity', id: 'Kapasitas Kursi Penumpang', ko: '승객 좌석 정원' },
  { en: 'Maximum passenger seats allowed for booking, hitchhike, and slot transfer.', id: 'Jumlah kursi penumpang maksimal yang diizinkan untuk booking, nebeng, dan tukar slot.', ko: '예약, 합승 및 슬롯 양도 시 허용되는 최대 탑승 인원입니다.' },
  { en: 'Passenger count exceeds this car seat capacity.', id: 'Jumlah penumpang melebihi kapasitas kursi mobil ini.', ko: '탑승 인원이 이 차량의 좌석 정원을 초과했습니다.' },
  { en: 'Message to', id: 'Pesan untuk', ko: '메시지 대상' },
  { en: 'Optional', id: 'Opsional', ko: '선택' },
  { en: 'Booking Holder', id: 'Pemesan Mobil', ko: '예약자' },
  { en: 'Sending...', id: 'Mengirim...', ko: '전송 중...' },
  { en: 'Send Hitchhike Request', id: 'Kirim Permintaan Nebeng', ko: '합승 요청 보내기' },
  { en: 'Send Cancel Negotiation', id: 'Kirim Permintaan Tukar/Batal Slot', ko: '취소/양도 요청 보내기' },
  { en: 'Need this car urgently for a client visit, can we coordinate?', id: 'Butuh mobil ini mendesak untuk kunjungan klien, boleh koordinasi tukar slot?', ko: '고객 방문으로 차량이 급히 필요합니다. 슬롯 조율이 가능할까요?' },
  { en: 'e.g. Client Visit / Site Inspection', id: 'cth. Kunjungan Klien / Inspeksi Lokasi', ko: '예: 고객사 방문 / 현장 점검' },
  { en: 'When the current holder accepts in their Inbox, this car timeslot transfers to you automatically and will require fresh approval from the Fleet Manager & Head of WS.', id: 'Saat pemesan saat ini menyetujui di Kotak Masuk, jadwal mobil ini otomatis dialihkan ke Anda dan memerlukan persetujuan ulang dari Fleet Manager & Head of WS.', ko: '현재 예약자가 받은함에서 승인하면 차량 시간 슬롯이 자동으로 양도되며 Fleet Manager 및 Head of WS의 신규 승인이 필요합니다.' },
  { en: 'Approving cancels your booking and automatically transfers this car timeslot to the requester. Fresh approval from Fleet Manager & Head of WS will be required.', id: 'Menyetujui akan membatalkan booking Anda dan otomatis mengalihkan jadwal mobil ini ke pemohon. Persetujuan ulang dari Fleet Manager & Head of WS akan diperlukan.', ko: '승인하면 기존 예약이 취소되고 차량 시간 슬롯이 요청자에게 자동 양도됩니다. Fleet Manager 및 Head of WS의 신규 승인이 필요합니다.' },
  { en: 'Requester', id: 'Pemohon', ko: '요청자' },
  { en: 'Car', id: 'Mobil', ko: '차량' },
  { en: 'Purpose', id: 'Keperluan', ko: '목적' },
  { en: 'Message', id: 'Pesan', ko: '메시지' },
  { en: 'Accept Hitchhike', id: 'Setujui Nebeng', ko: '합승 승인' },
  { en: 'Reject', id: 'Tolak', ko: '거절' },
  { en: 'Approved', id: 'Disetujui', ko: '승인됨' },
  { en: 'Accepted', id: 'Diterima', ko: '수락됨' },
  { en: 'Rejected', id: 'Ditolak', ko: '거절됨' },
  { en: 'added to passengers', id: 'ditambahkan ke daftar penumpang', ko: '탑승자 목록에 추가됨' },
  { en: 'Cancellation accepted! Booking cancelled and transferred to requester', id: 'Pembatalan disetujui! Booking dibatalkan dan slot dialihkan ke pemohon', ko: '취소 및 양도가 승인되었습니다! 기존 예약이 취소되고 요청자에게 양도되었습니다' },
  { en: 'Hitchhike accepted! Passenger added to your booking.', id: 'Permintaan nebeng diterima! Penumpang ditambahkan ke booking Anda.', ko: '합승 요청이 수락되었습니다! 탑승자가 예약에 추가되었습니다.' },
  { en: 'Hitchhike request rejected.', id: 'Permintaan nebeng ditolak.', ko: '합승 요청이 거절되었습니다.' },
  { en: 'Cancellation request rejected. Your booking remains active.', id: 'Permintaan pembatalan/tukar slot ditolak. Booking Anda tetap aktif.', ko: '취소/양도 요청이 거절되었습니다. 기존 예약이 유지됩니다.' },
  { en: 'Tap to read full message', id: 'Ketuk untuk baca pesan lengkap', ko: '눌러서 전체 메시지 보기' },
  { en: 'Notification Details', id: 'Detail Notifikasi', ko: '알림 상세' },
  { en: 'In Use Now', id: 'Sedang Digunakan', ko: '현재 운행 중' },
  { en: 'Available All Day', id: 'Tersedia Sepanjang Hari', ko: '종일 이용 가능' },
  { en: 'booked', id: 'dipesan', ko: '건 예약됨' },
  { en: 'Other booked dates', id: 'Tanggal lain yang dipesan', ko: '다른 예약 날짜' },
  { en: 'Please enter your passenger nickname to hitchhike.', id: 'Silakan masukkan nama panggilan penumpang untuk nebeng.', ko: '합승할 탑승자 이름을 입력해 주세요.' },
  { en: 'Please enter both your Pickup Location and Destination for the transferred car slot.', id: 'Silakan isi Lokasi Jemput dan Tujuan untuk slot mobil yang dialihkan.', ko: '양도받을 차량의 픽업 위치와 목적지를 모두 입력해 주세요.' },
  { en: 'Clear pickup', id: 'Hapus lokasi jemput', ko: '픽업 위치 지우기' },
  { en: 'Clear destination', id: 'Hapus tujuan', ko: '목적지 지우기' },
  { en: 'Locating...', id: 'Mencari lokasi...', ko: '위치 확인 중...' },
  { en: 'Searching locations...', id: 'Mencari alamat...', ko: '위치 검색 중...' },
  { en: 'Server backend is still running an older process. Please click Stop then Start (or Restart) in cPanel Setup Node.js App, then try again.', id: 'Backend server masih menjalankan proses lama. Silakan klik Stop lalu Start (atau Restart) di cPanel Setup Node.js App, lalu coba lagi.', ko: '서버 백엔드가 이전 프로세스로 실행 중입니다. cPanel Setup Node.js App에서 Stop 후 Start(또는 Restart)를 누른 뒤 다시 시도해 주세요.' },
  { en: 'Auto-filled from route ETA', id: 'Diisi otomatis dari estimasi rute', ko: '경로 예상 시간으로 자동 입력됨' },
  { en: 'Editable', id: 'Dapat diubah', ko: '수정 가능' },
  { en: 'Route ETA', id: 'Estimasi Rute', ko: '경로 예상 시간' },
  { en: 'Start Odometer Photo', id: 'Foto Odometer Awal', ko: '출발 주행거리 사진' },
  { en: 'End Odometer Photo', id: 'Foto Odometer Akhir', ko: '도착 주행거리 사진' },
  { en: 'Start Odo', id: 'Odo Awal', ko: '출발 Odo' },
  { en: 'End Odo', id: 'Odo Akhir', ko: '도착 Odo' },
  { en: 'Tap to enlarge', id: 'Ketuk untuk perbesar', ko: '눌러서 확대' },
  { en: 'No start photo', id: 'Belum ada foto awal', ko: '출발 사진 없음' },
  { en: 'No end photo', id: 'Belum ada foto akhir', ko: '도착 사진 없음' },
  { en: 'Odo Photo', id: 'Foto Odo', ko: 'Odo 사진' },
  { en: 'Transferred', id: 'Dialihkan', ko: '양도됨' },
  { en: 'Transferred from', id: 'Dialihkan dari', ko: '양도 출처' },
  { en: 'Transferred To', id: 'Dialihkan Ke', ko: '양도 대상' },
  { en: 'Transferred From', id: 'Dialihkan Dari', ko: '양도 출처' },
  { en: 'View Audit Details', id: 'Lihat Detail Audit', ko: '감사 상세 보기' },
  { en: 'history', id: 'riwayat', ko: '이력' },
  { en: 'Note', id: 'Catatan', ko: '메모' },
  // Driver Route & External Navigation App Chooser
  { en: 'Live Trip Route', id: 'Rute Perjalanan Langsung', ko: '실시간 운행 경로' },
  { en: 'Assigned Trip Route', id: 'Rute Perjalanan Ditugaskan', ko: '배정된 운행 경로' },
  { en: 'View Route on Map', id: 'Lihat Rute di Peta', ko: '지도에서 경로 보기' },
  { en: 'Navigate', id: 'Navigasi', ko: '내비게이션' },
  { en: 'Open Navigation App', id: 'Buka Aplikasi Navigasi', ko: '내비게이션 앱 열기' },
  { en: 'Choose your preferred navigation app', id: 'Pilih aplikasi navigasi pilihan Anda', ko: '선호하는 내비게이션 앱을 선택하세요' },
  { en: 'Turn-by-turn driving navigation', id: 'Navigasi berkendara belokan demi belokan', ko: '턴바이턴 차량 길안내' },
  { en: 'Live traffic & community route', id: 'Lalu lintas langsung & rute komunitas', ko: '실시간 교통 및 커뮤니티 경로' },
  { en: 'Amap / Gaode car navigation', id: 'Navigasi mobil Amap / Gaode', ko: 'Amap / 고덕 지도 차량 내비게이션' },
  { en: 'iOS / macOS driving directions', id: 'Petunjuk arah berkendara iOS / macOS', ko: 'iOS / macOS 차량 길찾기' },
  { en: 'Offline & highway car navigation', id: 'Navigasi mobil offline & jalan tol', ko: '오프라인 및 고속도로 차량 길안내' },
  { en: 'Copy Address for Other App', id: 'Salin Alamat untuk Aplikasi Lain', ko: '다른 앱용 주소 복사' },
  { en: 'Destination address copied to clipboard.', id: 'Alamat tujuan disalin ke papan klip.', ko: '목적지 주소가 클립보드에 복사되었습니다.' },
  { en: 'Passenger', id: 'Penumpang', ko: '탑승자' },
  // Complete App-Wide Audit Translations (Zero Untranslated Text)
  { en: 'Unable to read GPS location. Please search or pick a location below.', id: 'Tidak dapat membaca lokasi GPS. Silakan cari atau pilih lokasi di bawah.', ko: 'GPS 위치를 읽을 수 없습니다. 아래에서 위치를 검색하거나 선택해 주세요.' },
  { en: 'Please enter your username.', id: 'Silakan masukkan nama pengguna Anda.', ko: '사용자 이름을 입력해 주세요.' },
  { en: 'Please enter a valid WhatsApp / mobile phone number (at least 8 digits).', id: 'Silakan masukkan nomor WhatsApp / HP yang valid (minimal 8 digit).', ko: '유효한 WhatsApp / 휴대폰 번호(최소 8자리)를 입력해 주세요.' },
  { en: 'New password must be at least 6 characters.', id: 'Kata sandi baru minimal 6 karakter.', ko: '새 비밀번호는 최소 6자 이상이어야 합니다.' },
  { en: 'Account Registration', id: 'Pendaftaran Akun', ko: '계정 등록' },
  { en: 'Enter your nickname, group, WhatsApp phone number, username & password. Administrator approval is required before sign-in.', id: 'Masukkan nama panggilan, grup, nomor WhatsApp, nama pengguna & kata sandi. Persetujuan Administrator diperlukan sebelum masuk.', ko: '닉네임, 그룹, WhatsApp 번호, 사용자 이름 및 비밀번호를 입력하세요. 로그인 전 관리자 승인이 필요합니다.' },
  { en: 'Enter your username and registered WhatsApp number. Your request will appear in the Admin Console immediately, and you can also chat with the Admin on WhatsApp for free.', id: 'Masukkan nama pengguna dan nomor WhatsApp terdaftar Anda. Permintaan Anda akan langsung muncul di Konsol Admin, dan Anda juga dapat menghubungi Admin via WhatsApp gratis.', ko: '사용자 이름과 등록된 WhatsApp 번호를 입력하세요. 요청이 관리자 콘솔에 즉시 표시되며 WhatsApp으로 관리자에게 무료로 문의할 수도 있습니다.' },
  { en: 'e.g. Urgent trip today, please reset password', id: 'mis. Perjalanan mendesak hari ini, mohon reset kata sandi', ko: '예: 오늘 긴급 운행이 있어 비밀번호 재설정 요청합니다' },
  { en: 'Submitting...', id: 'Mengirim...', ko: '제출 중...' },
  { en: 'Pickup', id: 'Jemput', ko: '픽업' },
  { en: 'No phone number saved on this user profile. Copy and share the temporary password directly.', id: 'Tidak ada nomor telepon tersimpan di profil pengguna ini. Salin dan bagikan kata sandi sementara secara langsung.', ko: '이 사용자 프로필에 저장된 전화번호가 없습니다. 임시 비밀번호를 복사하여 직접 공유하세요.' },
  { en: 'Set a new temporary password for this user. All active sessions for this account will be signed out immediately, and you can send the new password via free WhatsApp link.', id: 'Atur kata sandi sementara baru untuk pengguna ini. Semua sesi aktif akun ini akan langsung keluar, dan Anda dapat mengirim kata sandi baru melalui tautan WhatsApp gratis.', ko: '이 사용자의 새 임시 비밀번호를 설정하세요. 이 계정의 모든 활성 세션이 즉시 로그아웃되며 무료 WhatsApp 링크로 새 비밀번호를 보낼 수 있습니다.' },
  { en: 'Admins can also reset any user password from User & Role Management below.', id: 'Admin juga dapat mereset kata sandi pengguna mana pun dari Manajemen Pengguna & Peran di bawah.', ko: '관리자는 아래 사용자 및 역할 관리에서 모든 사용자의 비밀번호를 재설정할 수도 있습니다.' },
  { en: 'Reset user password directly', id: 'Reset kata sandi pengguna secara langsung', ko: '사용자 비밀번호 직접 재설정' },
  { en: 'Add your WhatsApp / mobile phone number so the Administrator can verify and send password resets if needed.', id: 'Tambahkan nomor WhatsApp / HP Anda agar Administrator dapat memverifikasi dan mengirim reset kata sandi jika diperlukan.', ko: '필요 시 관리자가 확인하고 비밀번호 재설정을 보낼 수 있도록 WhatsApp / 휴대폰 번호를 추가하세요.' },
  { en: 'min', id: 'mnt', ko: '분' },
  { en: 'Standby / Deactivation Reason', id: 'Alasan Siaga / Nonaktif', ko: '대기 / 비활성화 사유' },
  { en: 'Energy Type', id: 'Jenis Energi', ko: '에너지 유형' },
  { en: 'Odometer', id: 'Odometer', ko: '주행거리계' },
  { en: 'Docs', id: 'Dokumen', ko: '문서' },
  { en: 'Samsung Mobility Fleet PWA', id: 'PWA Armada Mobilitas Samsung', ko: '삼성 모빌리티 차량 관제 PWA' },
  { en: 'GalaxyFleet includes a full PWA manifest and service worker for standalone installation:', id: 'GalaxyFleet dilengkapi manifest PWA penuh dan service worker untuk instalasi mandiri:', ko: 'GalaxyFleet은 독립 실행형 설치를 위한 전체 PWA 매니페스트와 서비스 워커를 포함합니다:' },
  { en: 'Add to Home screen', id: 'Tambahkan ke Layar Utama', ko: '홈 화면에 추가' },
  { en: 'Add to Home Screen', id: 'Tambahkan ke Layar Utama', ko: '홈 화면에 추가' },
  { en: 'Install app', id: 'Instal aplikasi', ko: '앱 설치' },
  { en: 'Install', id: 'Instal', ko: '설치' },
  { en: 'Fleet Manager (FM)', id: 'Manajer Armada (FM)', ko: '차량 관리자 (FM)' },
  { en: 'Head of WS (HWS)', id: 'Kepala WS (HWS)', ko: 'WS 파트장 (HWS)' },
  { en: 'GalaxyFleet Executive Management Report', id: 'Laporan Manajemen Eksekutif GalaxyFleet', ko: 'GalaxyFleet 경영진 관리 보고서' },
  { en: 'GALAXYFLEET EXECUTIVE MANAGEMENT REPORT', id: 'LAPORAN MANAJEMEN EKSEKUTIF GALAXYFLEET', ko: 'GALAXYFLEET 경영진 관리 보고서' },
  { en: 'Total Completed Trips', id: 'Total Perjalanan Selesai', ko: '총 완료 운행' },
  { en: 'TOTAL COMPLETED TRIPS', id: 'TOTAL PERJALANAN SELESAI', ko: '총 완료 운행' },
  { en: 'Cumulative Trip Duration', id: 'Total Durasi Perjalanan', ko: '누적 운행 시간' },
  { en: 'Total Driver Road Time Logged', id: 'Total Waktu Berkendara Driver Tercatat', ko: '기록된 총 기사 운행 시간' },
  { en: 'Total Distance Traveled', id: 'Total Jarak Tempuh', ko: '총 주행 거리' },
  { en: 'Verified Odometer Mileage', id: 'Jarak Odometer Terverifikasi', ko: '검증된 주행거리계 거리' },
  { en: 'Total Operational Cost', id: 'Total Biaya Operasional', ko: '총 운영 비용' },
  { en: 'Fuel, EV, Toll, Parking & Maint', id: 'BBM, EV, Tol, Parkir & Perawatan', ko: '연료, EV, 통행료, 주차 및 정비' },
  { en: 'Plate Number', id: 'Nomor Polisi', ko: '차량 번호' },
  { en: 'Make & Model', id: 'Merek & Model', ko: '제조사 및 모델' },
  { en: 'Baseline Odo', id: 'Odometer Awal', ko: '기준 주행거리' },
  { en: 'Current Odo', id: 'Odometer Saat Ini', ko: '현재 주행거리' },
  { en: 'Distance Traveled', id: 'Jarak Tempuh', ko: '주행 거리' },
  { en: 'Fuel / Energy', id: 'BBM / Energi', ko: '연료 / 에너지' },
  { en: 'Cost (IDR)', id: 'Biaya (IDR)', ko: '비용 (IDR)' },
  { en: 'No vehicles registered yet.', id: 'Belum ada kendaraan terdaftar.', ko: '등록된 차량이 아직 없습니다.' },
  { en: 'Usage / Verified Metrics', id: 'Penggunaan / Metrik Terverifikasi', ko: '사용량 / 검증 지표' },
  { en: 'Gasoline Fuel', id: 'Bahan Bakar Bensin', ko: '휘발유 연료' },
  { en: 'Gasoline fleet fuel refuel receipts', id: 'Struk pengisian BBM armada bensin', ko: '휘발유 차량 주유 영수증' },
  { en: 'Electric Charging (EV)', id: 'Pengisian Listrik (EV)', ko: '전기차 충전 (EV)' },
  { en: 'EV charging station kilowatt hours', id: 'Kilowatt jam stasiun pengisian EV', ko: '전기차 충전소 전력량(kWh)' },
  { en: 'Tollway Operational Fees', id: 'Biaya Operasional Jalan Tol', ko: '고속도로 통행료' },
  { en: 'Receipt Verified', id: 'Struk Terverifikasi', ko: '영수증 확인됨' },
  { en: 'Electronic highway toll card reimbursements', id: 'Penggantian kartu tol elektronik', ko: '전자 고속도로 통행료 카드 정산' },
  { en: 'Facility & Parking Fees', id: 'Biaya Fasilitas & Parkir', ko: '시설 및 주차 요금' },
  { en: 'Official operational parking receipts', id: 'Struk parkir operasional resmi', ko: '공식 업무용 주차 영수증' },
  { en: 'Maintenance & Service', id: 'Perawatan & Servis', ko: '정비 및 서비스' },
  { en: 'Periodic Maintenance', id: 'Perawatan Berkala', ko: '정기 점검' },
  { en: 'Vehicle scheduled servicing, parts and repairs', id: 'Servis terjadwal, suku cadang, dan perbaikan kendaraan', ko: '차량 정기 점검, 부품 및 수리' },
  { en: 'GRAND TOTAL OPERATIONAL EXPENDITURE', id: 'TOTAL KESELURUHAN PENGELUARAN OPERASIONAL', ko: '총 운영 지출 합계' },
  { en: 'Prepared & Dispatched By', id: 'Disiapkan & Dikeluarkan Oleh', ko: '작성 및 배차 담당' },
  { en: 'Reviewed & Authorized By', id: 'Ditinjau & Disahkan Oleh', ko: '검토 및 승인 담당' },
  { en: 'Final Executive Sign-Off', id: 'Pengesahan Akhir Eksekutif', ko: '최종 임원 승인' },
  { en: 'Executive General Manager', id: 'General Manager Eksekutif', ko: '총괄 임원' },
  { en: 'Database & Operations Reset', id: 'Reset Database & Operasional', ko: '데이터베이스 및 운영 초기화' },
  { en: 'Wipe test operational data to insert real production fleet data', id: 'Hapus data uji operasional untuk memasukkan data armada produksi asli', ko: '실제 운영 차량 데이터를 입력하기 위해 테스트 데이터 초기화' },
  { en: 'Vehicle License Plates & Specs', id: 'Plat Nomor & Spesifikasi Kendaraan', ko: '차량 번호판 및 사양' },
  { en: 'Driver Names & Phone Numbers', id: 'Nama & Nomor Telepon Driver', ko: '기사 이름 및 전화번호' },
  { en: 'User Accounts & 13 Company Groups', id: 'Akun Pengguna & 13 Grup Perusahaan', ko: '사용자 계정 및 13개 사내 그룹' },
  { en: 'Test trip requests, bookings, driver dispatches, odometer logs, test receipts, and GPS breadcrumbs.', id: 'Permintaan perjalanan uji, pemesanan, disposisi driver, log odometer, struk uji, dan jejak GPS.', ko: '테스트 운행 요청, 예약, 배차, 주행거리 로그, 테스트 영수증 및 GPS 기록.' },
  { en: 'Filter', id: 'Filter', ko: '필터' },
  { en: 'ETA to Samsung', id: 'ETA ke Samsung', ko: '삼성 도착 예정' },
  { en: 'Distance', id: 'Jarak', ko: '거리' },
  { en: 'Arrival', id: 'Kedatangan', ko: '도착' },
  { en: 'Plate & Model', id: 'Plat & Model', ko: '번호판 및 모델' },
  { en: 'Energy / Battery', id: 'Energi / Baterai', ko: '에너지 / 배터리' },
  { en: 'Status / Pax', id: 'Status / Penumpang', ko: '상태 / 탑승자' },
  { en: 'Current Location / Pool', id: 'Lokasi Saat Ini / Pool', ko: '현재 위치 / 차고지' },
  { en: 'Locate & Contact', id: 'Lokasi & Kontak', ko: '위치 및 연락처' },
  { en: 'Group Username', id: 'Username Grup', ko: '그룹 사용자명' },
  { en: 'Assign Role', id: 'Tetapkan Peran', ko: '역할 지정' },
  { en: 'Action', id: 'Aksi', ko: '작업' },
  { en: 'EMP (Employee)', id: 'EMP (Karyawan)', ko: 'EMP (직원)' },
  { en: 'DRV (Driver)', id: 'DRV (Driver)', ko: 'DRV (기사)' },
  { en: 'FM (Fleet Operation PIC)', id: 'FM (PIC Operasional Armada)', ko: 'FM (차량 운영 담당자)' },
  { en: 'HWS (Head Of WS Part)', id: 'HWS (Kepala Bagian WS)', ko: 'HWS (WS 파트장)' },
  { en: 'ADM (Admin)', id: 'ADM (Admin)', ko: 'ADM (관리자)' },
  { en: 'Create approved accounts, assign groups (including Driver groups), deactivate/activate, or delete users', id: 'Buat akun terverifikasi, tetapkan grup (termasuk grup Driver), nonaktifkan/aktifkan, atau hapus pengguna', ko: '승인된 계정 생성, 그룹 배정(기사 그룹 포함), 비활성화/활성화 또는 사용자 삭제' },
  { en: 'DRV (Driver Account)', id: 'DRV (Akun Driver)', ko: 'DRV (기사 계정)' },
  { en: 'Nickname & Username', id: 'Nama Panggilan & Username', ko: '닉네임 및 사용자명' },
  { en: 'Group (Department)', id: 'Grup (Departemen)', ko: '그룹 (부서)' },
  { en: 'Actions (Approve / Deactivate / Delete)', id: 'Aksi (Setujui / Nonaktifkan / Hapus)', ko: '작업 (승인 / 비활성화 / 삭제)' },
  { en: 'Plate', id: 'Plat', ko: '번호판' },
  { en: 'Dedicated Driver', id: 'Driver Khusus', ko: '전담 기사' },
  { en: 'Type', id: 'Tipe', ko: '유형' },
  { en: 'Energy', id: 'Energi', ko: '에너지' },
  { en: 'Actions', id: 'Aksi', ko: '작업' },
  { en: 'Link User Account', id: 'Tautkan Akun Pengguna', ko: '사용자 계정 연결' },
  { en: 'Class A', id: 'SIM A', ko: '1종 보통 (Class A)' },
  { en: 'Class B1', id: 'SIM B1', ko: '1종 대형 B1 (Class B1)' },
  { en: 'Class B2', id: 'SIM B2', ko: '1종 대형 B2 (Class B2)' },
  { en: 'Photo', id: 'Foto', ko: '사진' },
  { en: 'Driver Group', id: 'Grup Driver', ko: '기사 그룹' },
  { en: 'Licence', id: 'SIM', ko: '면허' },
  { en: 'Toggle Status', id: 'Ubah Status', ko: '상태 전환' },
  { en: 'Group Name', id: 'Nama Grup', ko: '그룹명' },
  { en: 'Code', id: 'Kode', ko: '코드' },
  { en: 'Official / Active', id: 'Resmi / Aktif', ko: '공식 / 활성' },
  { en: 'Record Fuel', id: 'Catat BBM', ko: '주유 기록' },
  { en: 'Litres', id: 'Liter', ko: '리터' },
  { en: 'Cost', id: 'Biaya', ko: '비용' },
  { en: 'Odo', id: 'Odo', ko: '주행거리' },
  { en: 'Select EV', id: 'Pilih EV', ko: '전기차 선택' },
  { en: 'Record EV Session', id: 'Catat Sesi EV', ko: 'EV 충전 기록' },
  { en: 'Both Gas & EV', id: 'Bensin & EV', ko: '휘발유 및 EV 모두' },
  { en: 'Gasoline Only', id: 'Khusus Bensin', ko: '휘발유 전용' },
  { en: 'Electric Only', id: 'Khusus Listrik (EV)', ko: '전기차 전용' },
  { en: 'Date', id: 'Tanggal', ko: '날짜' },
  { en: 'Gas (Gasoline)', id: 'Bensin', ko: '휘발유' },
  { en: 'Cleaning', id: 'Pembersihan', ko: '세차/청소' },
  { en: 'Accessories', id: 'Aksesoris', ko: '액세서리' },
  { en: 'Category', id: 'Kategori', ko: '카테고리' },
  { en: 'Submitted By', id: 'Diajukan Oleh', ko: '제출자' },
  { en: 'Receipt', id: 'Struk', ko: '영수증' },
  { en: 'No expense records or reimbursement claims.', id: 'Tidak ada catatan biaya atau klaim penggantian.', ko: '비용 기록이나 정산 요청이 없습니다.' },
  { en: 'None', id: 'Tidak ada', ko: '없음' },
  { en: 'Version', id: 'Versi', ko: '버전' },
  { en: 'Entity', id: 'Entitas', ko: '대상' },
  { en: 'Document', id: 'Dokumen', ko: '문서' },
  { en: 'Expiry', id: 'Kedaluwarsa', ko: '만료일' },
  { en: 'Dist', id: 'Jarak', ko: '거리' },
  { en: 'DRIVER TRIP TIME ELAPSED', id: 'WAKTU PERJALANAN DRIVER', ko: '기사 누적 운행 시간' },
  { en: 'Cumulative driving hours count', id: 'Jumlah jam berkendara kumulatif', ko: '누적 운전 시간 합계' },
  { en: 'TOTAL OPERATING COST (IDR)', id: 'TOTAL BIAYA OPERASIONAL (IDR)', ko: '총 운영 비용 (IDR)' },
  { en: 'Gas, EV, Toll & Parking', id: 'Bensin, EV, Tol & Parkir', ko: '주유, EV, 통행료 및 주차' },
  { en: 'THIS MONTH USAGE', id: 'PENGGUNAAN BULAN INI', ko: '이번 달 사용량' },
  { en: 'Gasoline Fleet Summary', id: 'Ringkasan Armada Bensin', ko: '휘발유 차량 요약' },
  { en: 'Electric (EV) Fleet Summary', id: 'Ringkasan Armada Listrik (EV)', ko: '전기차(EV) 요약' },
  { en: 'Electronic toll collection', id: 'Pembayaran tol elektronik', ko: '전자 통행료 결제' },
  { en: 'Parking & Facility Fees', id: 'Biaya Parkir & Fasilitas', ko: '주차 및 시설 요금' },
  { en: 'Parking receipts verified', id: 'Struk parkir terverifikasi', ko: '주차 영수증 확인됨' },
  { en: 'Trip ID', id: 'ID Perjalanan', ko: '운행 ID' },
  { en: 'Purpose & Destination', id: 'Tujuan & Destinasi', ko: '목적 및 목적지' },
  { en: 'Time Elapsed (Hours & Mins)', id: 'Durasi (Jam & Menit)', ko: '소요 시간 (시간 및 분)' },
  { en: 'Time (UTC)', id: 'Waktu (UTC)', ko: '시간 (UTC)' },
  { en: 'Actor', id: 'Pelaku', ko: '수행자' },
  { en: 'Audit Details & Payload', id: 'Detail Audit & Data', ko: '감사 상세 및 페이로드' },
  { en: 'Inspect State Payload', id: 'Periksa Data Status', ko: '상태 데이터 확인' },
  { en: 'ETA to Pickup', id: 'ETA ke Penjemputan', ko: '픽업지 도착 예정' },
  { en: 'Arrival at HQ Pool', id: 'Tiba di Pool Kantor Pusat', ko: '본사 차고지 도착' },
  { en: 'Live Driver Estimates', id: 'Estimasi Driver Langsung', ko: '실시간 기사 예상 시간' },
  { en: 'Chat Driver', id: 'Chat Driver', ko: '기사 채팅' },
  { en: 'Call Driver', id: 'Telepon Driver', ko: '기사 전화' },
  { en: 'Current Pool', id: 'Pool Saat Ini', ko: '현재 차고지' },
  { en: 'Ready for immediate reservation or scheduled dispatch.', id: 'Siap untuk pemesanan segera atau disposisi terjadwal.', ko: '즉시 예약 또는 예약 배차 가능합니다.' },
  { en: 'Live ETA to Samsung Jababeka', id: 'ETA Langsung ke Samsung Jababeka', ko: '삼성 자바베카 실시간 도착 예정' },
  { en: 'LIVE', id: 'LANGSUNG', ko: '실시간' },
  { en: 'Search driver position by name (e.g. Budi, Citra) or license plate (e.g. B 1024)...', id: 'Cari posisi driver berdasarkan nama (mis. Budi, Citra) atau plat nomor (mis. B 1024)...', ko: '기사 이름(예: Budi, Citra) 또는 차량 번호(예: B 1024)로 위치 검색...' },
  { en: 'Nickname / Full Name', id: 'Nama Panggilan / Nama Lengkap', ko: '닉네임 / 성명' },
  { en: 'Password (min 6 chars)', id: 'Kata Sandi (min 6 karakter)', ko: '비밀번호 (최소 6자)' },
  { en: 'Search nickname or @username...', id: 'Cari nama panggilan atau @username...', ko: '닉네임 또는 @사용자명 검색...' },
  { en: 'License Plate (e.g. B 1001 GF)', id: 'Plat Nomor (mis. B 1001 GF)', ko: '차량 번호판 (예: B 1001 GF)' },
  { en: 'Make (e.g. Toyota)', id: 'Merek (mis. Toyota)', ko: '제조사 (예: Toyota)' },
  { en: 'Model (e.g. Innova Zenix)', id: 'Model (mis. Innova Zenix)', ko: '모델 (예: Innova Zenix)' },
  { en: 'Car Type (MPV / SUV / Sedan)', id: 'Tipe Mobil (MPV / SUV / Sedan)', ko: '차종 (MPV / SUV / Sedan)' },
  { en: 'Odometer (km)', id: 'Odometer (km)', ko: '주행거리 (km)' },
  { en: 'Battery %', id: 'Baterai %', ko: '배터리 %' },
  { en: 'Parking Spot', id: 'Lokasi Parkir', ko: '주차 위치' },
  { en: 'Driver Full Name', id: 'Nama Lengkap Driver', ko: '기사 성명' },
  { en: 'Licence Number', id: 'Nomor SIM', ko: '면허 번호' },
  { en: 'Phone / Contact', id: 'Telepon / Kontak', ko: '전화번호 / 연락처' },
  { en: 'New Group name', id: 'Nama Grup baru', ko: '새 그룹 이름' },
  { en: 'Odo km', id: 'Odo km', ko: '주행거리 km' },
  { en: 'Start %', id: 'Awal %', ko: '시작 %' },
  { en: 'End %', id: 'Akhir %', ko: '종료 %' },
  { en: 'Filter by action or actor...', id: 'Filter berdasarkan aksi atau pelaku...', ko: '작업 또는 수행자로 필터...' },
  { en: 'End Battery %', id: 'Baterai Akhir %', ko: '종료 배터리 %' },
  { en: 'Return parking spot', id: 'Lokasi parkir kembali', ko: '반납 주차 위치' },
  { en: 'Password reset request dismissed.', id: 'Permintaan reset kata sandi ditolak.', ko: '비밀번호 재설정 요청이 기각되었습니다.' },
  { en: 'Push notifications active. Alerts will appear here and on your device.', id: 'Notifikasi push aktif. Peringatan akan muncul di sini dan di perangkat Anda.', ko: '푸시 알림이 활성화되었습니다. 알림이 여기와 기기에 표시됩니다.' },
  { en: 'Geolocation is not supported by your browser. Please search or pin on the map.', id: 'Geolokasi tidak didukung oleh browser Anda. Silakan cari atau tandai di peta.', ko: '브라우저에서 위치 정보를 지원하지 않습니다. 지도에서 검색하거나 핀을 지정하세요.' },
  { en: 'Unable to read GPS position. Type an address or use Pin on map.', id: 'Tidak dapat membaca posisi GPS. Ketik alamat atau gunakan Tandai di peta.', ko: 'GPS 위치를 읽을 수 없습니다. 주소를 입력하거나 지도에서 선택하세요.' },
  { en: 'Please enter valid departure and return dates/times.', id: 'Silakan masukkan tanggal/waktu berangkat dan kembali yang valid.', ko: '유효한 출발 및 복귀 날짜/시간을 입력해 주세요.' },
  { en: 'Please select a post-event pick-up time for Round Trip bookings.', id: 'Silakan pilih waktu penjemputan kembali untuk pemesanan Pulang-Pergi.', ko: '왕복 예약의 복귀 픽업 시간을 선택해 주세요.' },
  { en: 'Post-event pick-up time must be after departure time.', id: 'Waktu penjemputan kembali harus setelah waktu berangkat.', ko: '복귀 픽업 시간은 출발 시간 이후여야 합니다.' },
  { en: 'Final return time must be at or after the post-event pick-up time.', id: 'Waktu kembali akhir harus sama dengan atau setelah waktu penjemputan kembali.', ko: '최종 복귀 시간은 복귀 픽업 시간과 같거나 이후여야 합니다.' },
  { en: 'No available vehicles are currently registered in the fleet. Please contact Fleet Manager.', id: 'Saat ini belum ada kendaraan tersedia yang terdaftar di armada. Silakan hubungi Manajer Armada.', ko: '현재 차량단에 등록된 이용 가능한 차량이 없습니다. 차량 관리자에게 문의하세요.' },
  { en: 'Request sent! Awaiting Fleet Manager approval & car assignment.', id: 'Permintaan terkirim! Menunggu persetujuan Manajer Armada & penugasan mobil.', ko: '요청이 전송되었습니다! 차량 관리자 승인 및 차량 배정을 기다리고 있습니다.' },
  { en: 'Cannot delete your own active administrator account.', id: 'Tidak dapat menghapus akun administrator aktif Anda sendiri.', ko: '자신의 활성 관리자 계정은 삭제할 수 없습니다.' },
  { en: 'New vehicle registered in fleet.', id: 'Kendaraan baru terdaftar di armada.', ko: '새 차량이 차량단에 등록되었습니다.' },
  { en: 'Vehicle specifications, license plate, and operational status updated.', id: 'Spesifikasi kendaraan, plat nomor, dan status operasional diperbarui.', ko: '차량 사양, 번호판 및 운행 상태가 업데이트되었습니다.' },
  { en: 'Driver profile saved with group assignment.', id: 'Profil driver disimpan dengan penugasan grup.', ko: '기사 프로필이 그룹 배정과 함께 저장되었습니다.' },
  { en: 'Approved user account created.', id: 'Akun pengguna terverifikasi telah dibuat.', ko: '승인된 사용자 계정이 생성되었습니다.' },
  { en: 'Group added.', id: 'Grup ditambahkan.', ko: '그룹이 추가되었습니다.' },
  { en: 'Trip completed! Thank you for using GalaxyFleet.', id: 'Perjalanan selesai! Terima kasih telah menggunakan GalaxyFleet.', ko: '운행이 완료되었습니다! GalaxyFleet을 이용해 주셔서 감사합니다.' },
  { en: 'Trip was cancelled.', id: 'Perjalanan dibatalkan.', ko: '운행이 취소되었습니다.' },
  { en: 'Please select an operational vehicle.', id: 'Silakan pilih kendaraan operasional.', ko: '운행 차량을 선택해 주세요.' },
  { en: 'Please enter a valid expense amount.', id: 'Silakan masukkan jumlah biaya yang valid.', ko: '유효한 비용 금액을 입력해 주세요.' },
  { en: 'Receipt file exceeds 15 MB size limit.', id: 'File struk melebihi batas ukuran 15 MB.', ko: '영수증 파일이 15MB 크기 제한을 초과합니다.' },
  { en: 'Gasoline fuel record saved.', id: 'Catatan pengisian bensin disimpan.', ko: '휘발유 주유 기록이 저장되었습니다.' },
  { en: 'EV charging session recorded.', id: 'Sesi pengisian EV tercatat.', ko: '전기차 충전 기록이 저장되었습니다.' },
  { en: 'Maintenance scheduled.', id: 'Perawatan dijadwalkan.', ko: '정비가 예약되었습니다.' },
  { en: 'Expense submitted.', id: 'Biaya diajukan.', ko: '비용이 제출되었습니다.' },
  { en: 'Document stored.', id: 'Dokumen disimpan.', ko: '문서가 저장되었습니다.' },
  { en: 'Failed to process odometer photo.', id: 'Gagal memproses foto odometer.', ko: '주행거리 사진 처리에 실패했습니다.' },
  { en: 'Driver contact number not registered.', id: 'Nomor kontak driver belum terdaftar.', ko: '기사 연락처가 등록되지 않았습니다.' },
  { en: 'Mandatory: Driver must take a photo of the odometer before starting the trip.', id: 'Wajib: Driver harus mengambil foto odometer sebelum memulai perjalanan.', ko: '필수: 기사는 운행 시작 전 주행거리계 사진을 촬영해야 합니다.' },
  { en: 'Odometer photo & manual reading verified, trip started!', id: 'Foto odometer & angka manual terverifikasi, perjalanan dimulai!', ko: '주행거리 사진 및 수동 입력 확인 완료, 운행이 시작되었습니다!' },
  { en: 'Multi-destination active: Enter stopover points along your route.', id: 'Multi-tujuan aktif: Masukkan titik singgah pada rute perjalanan.', ko: '다중 목적지 활성화: 경로에 경유지를 입력하세요.' },
  { en: 'Trip Purpose is required. Please select or type your trip purpose before booking.', id: 'Tujuan perjalanan (Trip Purpose) wajib diisi. Silakan pilih atau ketik tujuan perjalanan Anda sebelum memesan.', ko: '운행 목적은 필수입니다. 예약 전에 운행 목적을 선택하거나 입력해 주세요.' },
  { en: 'Pickup time drum wheel picker', id: 'Pemilih waktu penjemputan drum wheel', ko: '픽업 시간 휠 선택기' },
  { en: 'Select date', id: 'Pilih tanggal', ko: '날짜 선택' },
  { en: 'Select pickup time slot', id: 'Pilih slot waktu penjemputan', ko: '픽업 시간대 선택' },
  // Quick Reimbursement Claim & 1-Step Approval
  { en: 'Quick Claim', id: 'Klaim Cepat', ko: '빠른 청구' },
  { en: 'Submit Parking, Toll, Fuel, or EV Charging receipts for weekly/monthly reimbursement', id: 'Unggah struk Parkir, Tol, BBM, atau EV Charging untuk penggantian mingguan/bulanan', ko: '주간/월간 정산을 위해 주차, 통행료, 주유 또는 EV 충전 영수증을 제출하세요' },
  { en: 'Approved (Unpaid)', id: 'Disetujui (Belum Dibayar)', ko: '승인됨 (미지급)' },
  { en: 'Paid This Month', id: 'Sudah Diganti Bulan Ini', ko: '이번 달 지급 완료' },
  { en: 'Paid / Reimbursed', id: 'Sudah Diganti', ko: '지급 완료' },
  { en: 'Unpaid', id: 'Belum Dibayar', ko: '미지급' },
  { en: 'Mark Paid', id: 'Tandai Dibayar', ko: '지급 완료 표시' },
  { en: 'Marked as paid!', id: 'Ditandai sudah dibayar!', ko: '지급 완료로 표시되었습니다!' },
  { en: 'Claim approved! Ready for payout.', id: 'Klaim disetujui! Siap untuk dibayarkan.', ko: '청구가 승인되었습니다! 지급 대기 중입니다.' },
  { en: 'Claim rejected.', id: 'Klaim ditolak.', ko: '청구가 거절되었습니다.' },
  { en: 'Reimbursement claim submitted for FM / Admin approval!', id: 'Klaim reimbursement berhasil dikirim untuk persetujuan FM / Admin!', ko: '정산 청구가 FM / 관리자 승인을 위해 제출되었습니다!' },
  { en: 'Quick Notes (Optional)', id: 'Catatan Singkat (Opsional)', ko: '간단 메모 (선택)' },
  { en: 'e.g. Parkir Gedung, Tol Cikarang, Isi BBM', id: 'mis. Parkir Gedung, Tol Cikarang, Isi BBM', ko: '예: 빌딩 주차, 고속도로 통행료, 주유' },
  // Trip-Linked Petty Cash, Parkir Liar, Document Scan & 6-Category Receipt Report
  { en: 'Trip Expense & Receipt Scan', id: 'Biaya Perjalanan & Scan Struk', ko: '운행 비용 및 영수증 스캔' },
  { en: 'Link every Petty Cash / extra trip cost directly to an app Trip Order', id: 'Hubungkan setiap Petty Cash / biaya tambahan langsung ke pesanan (Trip Order) di aplikasi', ko: '모든 소액현금 및 추가 운행 비용을 앱 운행 주문에 직접 연결합니다' },
  { en: 'Anti-Fraud Control: Every transaction must be linked to an active or completed Trip Order.', id: 'Kontrol Anti-Kecurangan: Setiap transaksi wajib terhubung ke Trip Order aktif / selesai.', ko: '부정 방지 관리: 모든 거래는 진행 중 또는 완료된 운행 주문에 연결되어야 합니다.' },
  { en: 'Linked Trip Order (Required for Petty Cash Monitoring)', id: 'Pesanan Trip Terkait (Wajib untuk Pantau Petty Cash)', ko: '연결된 운행 주문 (소액현금 관리 필수)' },
  { en: 'No Trip Order available yet. Petty Cash / trip expenses can only be logged for an assigned or completed Trip Order.', id: 'Belum ada pesanan (Trip Order). Transaksi Petty Cash / biaya trip hanya dapat dicatat jika ada tugas perjalanan dari aplikasi.', ko: '연결 가능한 운행 주문이 없습니다. 배정되거나 완료된 운행 주문이 있어야 비용을 기록할 수 있습니다.' },
  { en: 'Every Petty Cash / trip expense must be linked to a Trip Order from the app.', id: 'Setiap transaksi Petty Cash / biaya trip wajib terhubung dengan pesanan (Trip Order) dari aplikasi.', ko: '모든 소액현금/운행 비용은 앱의 운행 주문에 연결되어야 합니다.' },
  { en: 'Trip Petty Cash expense recorded & linked to Trip Order!', id: 'Biaya Petty Cash perjalanan berhasil dicatat & terhubung ke Trip Order!', ko: '운행 소액현금 비용이 기록되어 운행 주문에 연결되었습니다!' },
  { en: 'Funding Source', id: 'Sumber Dana', ko: '지급 수단' },
  { en: 'Personal Reimbursement', id: 'Reimbursement Pribadi', ko: '개인 정산' },
  { en: 'Driver Cash', id: 'Uang Pribadi Driver', ko: '운전자 개인 지출' },
  { en: 'Charge EV hidden for non-EV', id: 'Charge EV hanya untuk mobil listrik', ko: 'EV 충전은 전기차 전용' },
  { en: 'Parking Receipt Type (Indonesia)', id: 'Jenis Parkir (Sesuai Kondisi Indonesia)', ko: '주차 유형 (인도네시아 기준)' },
  { en: 'Official Parking (Scan)', id: 'Struk Parkir Resmi (Scan)', ko: '공식 주차 영수증 (스캔)' },
  { en: 'Unofficial Parking (No Receipt)', id: 'Parkir Liar (Tanpa Struk)', ko: '비공식 주차 (영수증 없음)' },
  { en: 'No paper receipt needed. Recorded as a verified digital voucher linked to this Trip Order so drivers never have to absorb unofficial parking costs out of pocket.', id: 'Tanpa perlu struk kertas. Tercatat sebagai voucher digital terverifikasi pada Trip Order ini agar driver tidak perlu menanggung biaya parkir liar sendiri.', ko: '종이 영수증이 필요 없습니다. 운전자가 비공식 주차비를 개인 부담하지 않도록 운행 주문에 연결된 디지털 전표로 기록됩니다.' },
  { en: 'Scan Receipt Photo / Document', id: 'Scan Foto Struk / Dokumen', ko: '영수증 사진 / 문서 스캔' },
  { en: 'Scan Format (B&W Crisp)', id: 'Format Scan (Hitam Putih Jelas)', ko: '스캔 형식 (선명한 흑백)' },
  { en: 'Original Color Photo', id: 'Foto Warna Asli', ko: '원본 컬러 사진' },
  { en: 'Scan Format Ready', id: 'Format Scan Siap', ko: '스캔 형식 준비됨' },
  { en: 'Scan Format', id: 'Format Scan', ko: '스캔 형식' },
  { en: 'Auto-converts receipt photos to crisp black & white Document Scan format for monthly A4 category reports.', id: 'Otomatis mengubah foto struk menjadi format Document Scan hitam-putih yang jelas untuk laporan bulanan A4 per kategori.', ko: '영수증 사진을 월간 A4 카테고리 보고서용 선명한 흑백 문서 스캔 형식으로 자동 변환합니다.' },
  { en: 'Trip Extra Costs (Gojek-Style)', id: 'Biaya Tambahan Perjalanan (Model Gojek)', ko: '운행 추가 비용 (고젝 스타일)' },
  { en: 'Record Parkir Liar, Official Parking, Toll, or Fuel directly on Trip', id: 'Catat Parkir Liar, Parkir Resmi, Tol, atau BBM langsung pada Trip', ko: '비공식 주차, 공식 주차, 통행료, 주유 비용을 운행에 직접 기록하세요' },
  { en: 'Scan Receipt', id: 'Scan Struk', ko: '영수증 스캔' },
  { en: 'Petty Cash & Trip Costs', id: 'Petty Cash & Biaya Perjalanan', ko: '소액현금 및 운행 비용' },
  { en: 'Every Petty Cash expense is linked to an app Trip Order with automatic receipt scan', id: 'Setiap transaksi Petty Cash terhubung dengan pesanan Trip Order & scan struk otomatis', ko: '모든 소액현금 지출은 자동 영수증 스캔과 함께 앱 운행 주문에 연결됩니다' },
  { en: 'Trip Costs', id: 'Biaya Trip', ko: '운행 비용' },
  { en: 'No trip extra costs yet', id: 'Belum ada biaya tambahan trip', ko: '기록된 추가 운행 비용 없음' },
  { en: 'Add Trip Cost', id: 'Catat Biaya Trip', ko: '운행 비용 추가' },
  { en: 'Expenses & Receipt Reports', id: 'Biaya & Laporan Kumpulan Struk', ko: '비용 및 영수증 보고서' },
  { en: 'Verify trip-linked Petty Cash claims & print 6-category scanned receipt collages', id: 'Verifikasi klaim Petty Cash berbasis Trip Order & cetak kumpulan struk scan 6 kategori', ko: '운행 주문 연동 소액현금 청구 확인 및 6개 카테고리 스캔 영수증 보고서 인쇄' },
  { en: 'Claims & Approvals', id: 'Daftar Klaim & Approval', ko: '청구 및 승인 목록' },
  { en: 'Grouped Receipt Report (6 Categories)', id: 'Laporan Kumpulan Struk (6 Kategori)', ko: '카테고리별 영수증 보고서 (6종)' },
  { en: 'Grouped Receipt Scan Report (A4 Ready)', id: 'Laporan Kumpulan Struk Format Scan (Siap Cetak A4)', ko: '카테고리별 스캔 영수증 보고서 (A4 인쇄용)' },
  { en: 'Print / Save PDF', id: 'Cetak / Simpan PDF', ko: '인쇄 / PDF 저장' },
  { en: 'All Periods', id: 'Semua Periode', ko: '전체 기간' },
  { en: 'All Operational Vehicles', id: 'Semua Kendaraan Operasional', ko: '전체 운행 차량' },
  { en: 'All 6 Categories', id: 'Semua 6 Kategori', ko: '전체 6개 카테고리' },
  { en: 'All Funding Sources', id: 'Semua Sumber Dana', ko: '전체 지급 수단' },
  { en: 'All Statuses', id: 'Semua Status', ko: '전체 상태' },
  { en: 'Usage Summary & Receipt Grouping', id: 'Ringkasan Pemakaian & Pengelompokan Struk', ko: '카테고리별 사용 요약 및 영수증 분류' },
  { en: 'recorded transactions', id: 'transaksi tercatat', ko: '건 기록됨' },
  { en: 'Transactions', id: 'Transaksi', ko: '거래 수' },
  { en: 'Total Usage', id: 'Total Pemakaian', ko: '총 사용 금액' },
  { en: 'receipts', id: 'struk', ko: '영수증' },
  { en: 'transactions', id: 'transaksi', ko: '건' },
  { en: 'No expense records match the selected filters.', id: 'Tidak ada data transaksi yang sesuai filter yang dipilih.', ko: '선택한 필터와 일치하는 비용 기록이 없습니다.' },
  { en: 'Digital Voucher', id: 'Voucher Digital', ko: '디지털 전표' },
  { en: 'Petty Cash verified & replenished!', id: 'Petty Cash terverifikasi & saldo dipulihkan!', ko: '소액현금 확인 및 보충 완료!' },
  { en: 'Parking Receipts', id: 'Struk Parkir', ko: '주차 영수증' },
  { en: 'Toll Receipts', id: 'Struk Toll', ko: '통행료 영수증' },
  { en: 'Fuel / Gasoline Receipts', id: 'Struk Bensin', ko: '주유 영수증' },
  { en: 'EV Charging Receipts', id: 'Struk Charge EV', ko: 'EV 충전 영수증' },
  { en: 'Car Care Receipts', id: 'Struk Perawatan Mobil', ko: '차량 관리 영수증' },
  { en: 'Vehicle Service & Maintenance Receipts', id: 'Struk Pembayaran Service / Maintenance Kendaraan', ko: '차량 정비 / 서비스 영수증' },
  { en: 'Car Care', id: 'Perawatan Mobil', ko: '차량 관리' },
  { en: 'Maintenance', id: 'Service / Maintenance', ko: '차량 정비' },
  { en: 'Please select an operational vehicle.', id: 'Silakan pilih kendaraan operasional.', ko: '운행 차량을 선택하세요.' },
  { en: 'Please enter a valid expense amount.', id: 'Silakan masukkan nominal biaya yang valid.', ko: '유효한 금액을 입력하세요.' },
  // Driver Home Base & Smart Commute (Home <-> Samsung Factory SEIN-P)
  { en: 'Driver Home Location', id: 'Lokasi Rumah Driver', ko: '운전자 자택 위치' },
  { en: 'Used for Home ↔ Samsung Factory (SEIN-P) Commute Routing & Toll GPS Verification', id: 'Digunakan untuk rute Berangkat/Pulang Rumah ↔ Samsung Factory (SEIN-P) & verifikasi GPS tol', ko: '자택 ↔ 삼성 공장(SEIN-P) 출퇴근 경로 및 통행료 GPS 검증에 사용됩니다' },
  { en: 'Please select a home address from search or tap Use Current GPS Location.', id: 'Silakan pilih alamat rumah dari pencarian atau tekan Gunakan Lokasi GPS Saat Ini.', ko: '검색에서 자택 주소를 선택하거나 현재 GPS 위치 사용을 누르세요.' },
  { en: 'Driver Home Location saved & verified!', id: 'Lokasi Rumah Driver berhasil disimpan & diverifikasi!', ko: '운전자 자택 위치가 저장 및 검증되었습니다!' },
  { en: 'Home Location saved! Ready for Home ↔ Samsung Factory commute routing.', id: 'Lokasi Rumah tersimpan! Siap untuk rute berangkat/pulang ke Samsung Factory.', ko: '자택 위치가 저장되었습니다! 출퇴근 경로 안내 준비 완료.' },
  { en: 'Unable to read GPS location. Please allow GPS or search address below.', id: 'Gagal membaca GPS. Silakan izinkan GPS atau cari alamat di bawah.', ko: 'GPS 위치를 읽을 수 없습니다. GPS를 허용하거나 아래에서 주소를 검색하세요.' },
  { en: 'Use Current GPS Location (At Home)', id: 'Gunakan Lokasi GPS Saat Ini (Di Rumah)', ko: '현재 GPS 위치 사용 (자택에서)' },
  { en: 'Search Home Address / Area', id: 'Cari Alamat / Area Rumah', ko: '자택 주소 / 지역 검색' },
  { en: 'e.g. Perumahan Bekasi Barat, Cikarang Selatan, Karawang', id: 'mis. Perumahan Bekasi Barat, Cikarang Selatan, Karawang', ko: '예: 브카시 서부, 치카랑 남부, 카라왕' },
  { en: 'Registered Home Address', id: 'Alamat Rumah Terdaftar', ko: '등록된 자택 주소' },
  { en: 'Full home address', id: 'Alamat lengkap rumah', ko: '상세 자택 주소' },
  { en: 'Verified by Admin / Fleet Manager', id: 'Diverifikasi oleh Admin / Fleet Manager', ko: '관리자 / 차량 관리자 검증 완료' },
  { en: 'Save Home Location', id: 'Simpan Lokasi Rumah', ko: '자택 위치 저장' },
  { en: 'Home Pin', id: 'Pin Rumah', ko: '자택 위치' },
  { en: 'Home not registered', id: 'Rumah belum didaftarkan', ko: '자택 미등록' },
  { en: 'Unverified', id: 'Belum Verifikasi', ko: '미검증' },
  { en: 'Pending Verification', id: 'Menunggu Verifikasi', ko: '검증 대기' },
  { en: 'Commuting to SEIN-P', id: 'Menuju SEIN-P', ko: 'SEIN-P 출근 중' },
  { en: 'Commuting Home', id: 'Perjalanan Pulang', ko: '퇴근 중' },
  { en: 'Online at SEIN-P', id: 'Online di SEIN-P', ko: 'SEIN-P 온라인' },
  { en: 'Registered Driver Home', id: 'Rumah Terdaftar Driver', ko: '등록된 운전자 자택' },
  { en: 'Not registered yet — pin your Home for Commute & Toll verification', id: 'Belum didaftarkan — atur pin Rumah untuk rute Berangkat/Pulang & verifikasi Tol', ko: '미등록 — 출퇴근 경로 및 통행료 검증을 위해 자택을 등록하세요' },
  { en: 'Update Home', id: 'Ubah Rumah', ko: '자택 변경' },
  { en: 'Set Home', id: 'Atur Rumah', ko: '자택 등록' },
  { en: 'On the Way to Samsung Factory (SEIN-P)', id: 'Dalam Perjalanan ke Samsung Factory (SEIN-P)', ko: '삼성 공장(SEIN-P)으로 출근 중' },
  { en: 'Returning Home (Go Home)', id: 'Dalam Perjalanan Pulang ke Rumah', ko: '자택으로 퇴근 중' },
  { en: 'Online & Ready at Samsung Factory', id: 'Online & Siap Tugas di Samsung Factory', ko: '삼성 공장 온라인 대기 중' },
  { en: 'Offline / At Home', id: 'Offline / Di Rumah', ko: '오프라인 / 자택' },
  { en: 'Confirm arrival at SEIN-P once you arrive to record arrival time & log toll.', id: 'Konfirmasi tiba di SEIN-P saat sampai untuk catat jam tiba & klaim tol berangkat.', ko: '도착 시 SEIN-P 도착 확인을 눌러 도착 시간 기록 및 출근 통행료를 등록하세요.' },
  { en: 'Confirm arrival at Home to go Offline & log return toll.', id: 'Konfirmasi tiba di Rumah untuk Offline & catat tol pulang.', ko: '귀가 후 자택 도착 확인을 눌러 오프라인 전환 및 퇴근 통행료를 등록하세요.' },
  { en: 'Arrived at SEIN-P', id: 'Tiba di SEIN-P', ko: 'SEIN-P 도착' },
  { en: 'Ready to receive passenger dispatches', id: 'Siap menerima tugas perjalanan penumpang', ko: '탑승자 배차 대기 중' },
  { en: 'Turn Online at Home to start navigation to Samsung Factory (SEIN-P)', id: 'Aktifkan Online dari Rumah untuk mulai navigasi ke Samsung Factory (SEIN-P)', ko: '자택에서 온라인을 켜면 삼성 공장(SEIN-P) 경로 안내가 시작됩니다' },
  { en: 'Morning Commute: Home → Samsung Factory (SEIN-P)', id: 'Berangkat Kerja: Rumah → Samsung Factory (SEIN-P)', ko: '출근 운행: 자택 → 삼성 공장(SEIN-P)' },
  { en: 'Evening Commute: Samsung Factory (SEIN-P) → Home', id: 'Pulang Kerja: Samsung Factory (SEIN-P) → Rumah', ko: '퇴근 운행: 삼성 공장(SEIN-P) → 자택' },
  { en: 'Departed', id: 'Berangkat', ko: '출발' },
  { en: 'Navigate to SEIN-P', id: 'Navigasi ke SEIN-P', ko: 'SEIN-P 길안내' },
  { en: 'Navigate Home', id: 'Navigasi ke Rumah', ko: '자택 길안내' },
  { en: 'Confirm Arrival at SEIN-P', id: 'Konfirmasi Tiba di SEIN-P', ko: 'SEIN-P 도착 확인' },
  { en: 'Confirm Arrived Home', id: 'Konfirmasi Tiba di Rumah', ko: '자택 도착 확인' },
  { en: 'Online & Drive to Samsung Factory (SEIN-P)', id: 'Online & Berangkat ke Samsung Factory (SEIN-P)', ko: '온라인 및 삼성 공장(SEIN-P) 출발' },
  { en: 'Go Home (SEIN-P → Home)', id: 'Pulang Kerja (SEIN-P → Rumah)', ko: '퇴근하기 (SEIN-P → 자택)' },
  { en: 'Please register your Home location first before starting Go Home commute.', id: 'Silakan daftarkan lokasi Rumah terlebih dahulu sebelum memulai perjalanan Pulang.', ko: '퇴근 운행을 시작하기 전에 먼저 자택 위치를 등록해 주세요.' },
  { en: 'Log Morning Toll (Scan)', id: 'Catat Tol Berangkat (Scan)', ko: '출근 통행료 등록 (스캔)' },
  { en: 'Log Return Toll (Scan)', id: 'Catat Tol Pulang (Scan)', ko: '퇴근 통행료 등록 (스캔)' },
  { en: 'Heading to Samsung Factory (SEIN-P)', id: 'Menuju Samsung Factory (SEIN-P)', ko: '삼성 공장(SEIN-P) 이동 중' },
  { en: 'Heading Home (Go Home)', id: 'Perjalanan Pulang ke Rumah', ko: '자택으로 퇴근 중' },
  { en: 'Online! Navigating to Samsung Factory (SEIN-P)', id: 'Online! Navigasi menuju Samsung Factory (SEIN-P)', ko: '온라인! 삼성 공장(SEIN-P) 경로 안내 시작' },
  { en: 'Online! Commute to Samsung Factory (SEIN-P) started — route is live on your map.', id: 'Online! Perjalanan ke Samsung Factory (SEIN-P) dimulai — rute tampil di peta.', ko: '온라인! 삼성 공장(SEIN-P) 출근 경로가 지도에 표시됩니다.' },
  { en: 'Go Home commute started — route to your registered Home is live on your map.', id: 'Perjalanan Pulang dimulai — rute ke Rumah terdaftar tampil di peta.', ko: '퇴근 운행이 시작되었습니다 — 등록된 자택 경로가 지도에 표시됩니다.' },
  { en: 'Arrived at Samsung Factory (SEIN-P)', id: 'Tiba di Samsung Factory (SEIN-P)', ko: '삼성 공장(SEIN-P) 도착 완료' },
  { en: 'Arrived at Home & Offline', id: 'Tiba di Rumah & Offline', ko: '자택 도착 및 오프라인 전환' },
  { en: 'Inbound Toll (Home → SEIN-P)', id: 'Tol Berangkat (Home → SEIN-P)', ko: '출근 통행료 (자택 → SEIN-P)' },
  { en: 'Outbound Toll (SEIN-P → Home)', id: 'Tol Pulang (SEIN-P → Home)', ko: '퇴근 통행료 (SEIN-P → 자택)' },
  { en: 'Inbound Toll', id: 'Tol Berangkat', ko: '출근 통행료' },
  { en: 'Outbound Toll', id: 'Tol Pulang', ko: '퇴근 통행료' },
  { en: 'GPS Verified ✓', id: 'GPS Terverifikasi ✓', ko: 'GPS 검증됨 ✓' },
  { en: 'Outside Geofence (!)', id: 'Cek Radius GPS (!)', ko: 'GPS 반경 확인 (!)' },
  // Clean Concise UI Labels
  { en: 'Expense Claim', id: 'Klaim Biaya', ko: '비용 청구' },
  { en: 'Expense Claims', id: 'Klaim Biaya', ko: '비용 청구' },
  { en: 'Expense claim submitted.', id: 'Klaim biaya berhasil dikirim.', ko: '비용 청구가 제출되었습니다.' },
  { en: 'Trip Order', id: 'Trip Order', ko: '운행 주문' },
  { en: 'No active or completed trip available.', id: 'Belum ada trip aktif atau selesai.', ko: '진행 중이거나 완료된 운행이 없습니다.' },
  { en: 'Reimburse', id: 'Reimburse', ko: '개인 정산' },
  { en: 'Personal', id: 'Dana Pribadi', ko: '개인 지출' },
  { en: 'Fuel', id: 'Bensin', ko: '주유' },
  { en: 'Charge EV', id: 'Charge EV', ko: 'EV 충전' },
  { en: 'Service', id: 'Service', ko: '정비' },
  { en: 'With Receipt', id: 'Dengan Struk', ko: '영수증 있음' },
  { en: 'No Receipt', id: 'Tanpa Struk', ko: '영수증 없음' },
  { en: 'Parking (No Receipt)', id: 'Parkir Tanpa Struk', ko: '주차 (영수증 없음)' },
  { en: 'Receipt Photo', id: 'Foto Struk', ko: '영수증 사진' },
  { en: 'Original', id: 'Foto Asli', ko: '원본' },
  { en: 'Notes (Optional)', id: 'Catatan (Opsional)', ko: '메모 (선택)' },
  { en: 'Location or note', id: 'Lokasi atau catatan', ko: '위치 또는 메모' },
  { en: 'Trip Extra Costs', id: 'Biaya Tambahan Trip', ko: '추가 운행 비용' },
  { en: 'Total Trips', id: 'Total Trip', ko: '총 운행' },
  { en: 'Drive Time', id: 'Waktu Tugas', ko: '운행 시간' },
  { en: 'Reimbursed', id: 'Diganti', ko: '정산 완료' },
  { en: 'Heading to SEIN-P', id: 'Menuju SEIN-P', ko: 'SEIN-P 이동 중' },
  { en: 'Heading Home', id: 'Menuju Rumah', ko: '귀가 중' },
  { en: 'Online • Ready', id: 'Online • Siap', ko: '온라인 • 대기 중' },
  { en: 'Home Location', id: 'Lokasi Rumah', ko: '자택 위치' },
  { en: 'Not set', id: 'Belum diatur', ko: '미등록' },
  { en: 'Petty Cash & Reimburse', id: 'Petty Cash & Reimburse', ko: '소액현금 및 정산' },
  { en: 'Claims', id: 'Klaim', ko: '청구' },
  { en: 'Receipt Report', id: 'Laporan Struk', ko: '영수증 보고서' },
  { en: 'Add Entry', id: 'Catat Biaya', ko: '비용 추가' },
  { en: 'No Petty Cash claims.', id: 'Belum ada klaim Petty Cash.', ko: '소액현금 청구가 없습니다.' },
  { en: 'No Reimbursement claims.', id: 'Belum ada klaim Reimbursement.', ko: '개인 정산 청구가 없습니다.' },
  { en: 'Replenished', id: 'Saldo Dipulihkan', ko: '보충 완료' },
  { en: 'Approval', id: 'Approval', ko: '승인' },
  { en: 'Approved & Locked', id: 'Disetujui & Dikunci', ko: '승인 및 잠금 완료' },
  { en: 'Report Sign-Off', id: 'TTD Laporan', ko: '보고서 서명' },
  { en: 'Expand Map', id: 'Perbesar Peta', ko: '지도 확대' },
  { en: 'Exit Fullscreen Map', id: 'Tutup Layar Penuh', ko: '전체 화면 닫기' },
  { en: 'View All Fleet & Users', id: 'Lihat Semua Armada & User', ko: '전체 차량 및 사용자 보기' },
  { en: 'Zoom in', id: 'Perbesar', ko: '확대' },
  { en: 'Zoom out', id: 'Perkecil', ko: '축소' },
  { en: 'Search driver, plate, or passenger...', id: 'Cari driver, plat nomor, atau penumpang...', ko: '기사, 차량번호, 탑승자 검색...' },
  { en: 'Locate on Map', id: 'Lihat di Peta', ko: '지도에서 보기' },
  { en: 'Map zoom and view controls', id: 'Kontrol zoom dan tampilan peta', ko: '지도 확대/축소 및 보기 컨트롤' },
  { en: 'Home Base', id: 'Titik Rumah', ko: '자택 위치' },
  { en: 'Starting Point', id: 'Titik Rumah', ko: '출발지(자택)' },
  { en: 'Register', id: 'Daftar', ko: '등록' },
  { en: 'Locked', id: 'Terkunci', ko: '잠김' },
  { en: 'Pending FM', id: 'Menunggu FM', ko: 'FM 대기' },
  { en: 'Pending HWS', id: 'Menunggu HWS', ko: 'HWS 대기' },
  { en: 'No driver home base requests yet.', id: 'Belum ada pengajuan titik rumah driver.', ko: '기사 자택 위치 요청이 없습니다.' },
  { en: 'Initial Registration', id: 'Daftar Baru', ko: '최초 등록' },
  { en: 'Location Change', id: 'Ubah Titik', ko: '위치 변경' },
  { en: 'Previous', id: 'Sebelumnya', ko: '이전 위치' },
  { en: 'Approved by FM • Awaiting Head of WS', id: 'Disetujui FM • Menunggu Head of WS', ko: 'FM 승인됨 • Head of WS 대기 중' },
  { en: 'Stage 1 approved! Forwarded to Head of WS for final approval.', id: 'Tahap 1 disetujui! Diteruskan ke Head of WS untuk persetujuan akhir.', ko: '1단계 승인 완료! Head of WS 최종 승인 대기 중.' },
  { en: 'Home Base approved & locked for driver!', id: 'Titik rumah disetujui & dikunci untuk driver!', ko: '기사 자택 위치가 승인 및 잠금되었습니다!' },
  { en: 'Home Base request rejected.', id: 'Pengajuan titik rumah ditolak.', ko: '자택 위치 요청이 거절되었습니다.' },
  { en: 'Requires 2-stage approval: Fleet Manager (Stage 1) → Head of WS (Stage 2).', id: 'Perlu persetujuan 2 tahap: Fleet Manager (Tahap 1) → Head of WS (Tahap 2).', ko: '2단계 승인 필요: Fleet Manager(1단계) → Head of WS(2단계).' },
  { en: 'Reason for Location Change', id: 'Alasan Perubahan Lokasi', ko: '위치 변경 사유' },
  { en: 'Reason for home location change is required.', id: 'Alasan perubahan titik rumah wajib diisi.', ko: '자택 위치 변경 사유는 필수입니다.' },
  { en: 'Request Location Change', id: 'Ajukan Ubah Titik', ko: '위치 변경 요청' },
  { en: 'Submit for Approval', id: 'Ajukan Persetujuan', ko: '승인 요청' },
  { en: 'Home Base request submitted! Awaiting Fleet Manager (Stage 1) & Head of WS (Stage 2) approval.', id: 'Pengajuan titik rumah terkirim! Menunggu persetujuan FM (Tahap 1) & Head of WS (Tahap 2).', ko: '자택 위치 요청 제출 완료! FM(1단계) 및 Head of WS(2단계) 승인 대기 중.' },
  { en: 'Register Home Base', id: 'Daftarkan Titik Rumah', ko: '자택 위치 등록' },
  { en: 'Home Base Required', id: 'Titik Rumah Wajib Diatur', ko: '자택 위치 등록 필요' },
  { en: 'Inside 500m radius', id: 'Dalam radius 500m', ko: '반경 500m 이내' },
  { en: 'Must be within 500m of SEIN-P', id: 'Harus dalam radius 500m dari SEIN-P', ko: 'SEIN-P 반경 500m 이내여야 합니다' },
  { en: 'Must be within 500m of Home Base', id: 'Harus dalam radius 500m dari Rumah', ko: '자택 반경 500m 이내여야 합니다' },
  { en: 'Waiting for GPS signal...', id: 'Menunggu sinyal GPS...', ko: 'GPS 신호 대기 중...' },
  { en: 'Executive Standby', id: 'Executive Standby', ko: '임원 대기(Standby)' },
  { en: 'Standby / Block', id: 'Standby / Blok', ko: '대기 / 차단' },
  { en: 'Priority Duty', id: 'Tugas Prioritas', ko: '중요 업무' },
  { en: 'Priority Purpose', id: 'Keperluan Prioritas', ko: '중요 업무 사유' },
  { en: 'Blocked for Priority Duty', id: 'Diblokir untuk Keperluan Penting', ko: '중요 업무로 예약 차단됨' },
  { en: 'Standby Expense Limit (Rp)', id: 'Limit Biaya Standby (Rp)', ko: '대기 경비 한도 (Rp)' },
  { en: 'Adjust Limit', id: 'Ubah Limit', ko: '한도 조정' },
  { en: 'Release to Active', id: 'Aktifkan Kembali', ko: '활성 복귀' },
  { en: 'Approve & Block', id: 'Setujui & Blokir', ko: '승인 및 차단' },
  { en: 'Active Block', id: 'Aktif Diblokir', ko: '차단 활성' },
  { en: 'Released', id: 'Selesai', ko: '해제됨' },
  { en: 'Limit', id: 'Limit', ko: '한도' },
  { en: 'Used', id: 'Terpakai', ko: '사용' },
  { en: 'Remaining', id: 'Sisa', ko: '잔액' },
  { en: 'Until', id: 'Sampai', ko: '종료 예정' },
  { en: 'Estimated Until (Optional)', id: 'Estimasi Sampai (Opsional)', ko: '예상 종료 시간 (선택)' },
  { en: 'Flexible Standby Mode', id: 'Mode Standby Fleksibel', ko: '유연 대기 모드' },
  { en: 'Claim Standby Toll / Parking / Operational Funds', id: 'Klaim Dana Operasional Standby', ko: '대기 운영 자금 청구' },
  { en: 'Requires Head of WS approval', id: 'Wajib persetujuan Head of WS', ko: 'Head of WS 승인 필요' },
  { en: 'Approve Over-Limit (HWS)', id: 'Setujui Over-Limit (HWS)', ko: '한도초과 승인 (HWS)' },
  { en: 'Awaiting Head of WS (Over-Limit)', id: 'Menunggu Head of WS (Over-Limit)', ko: 'Head of WS 승인 대기 (한도초과)' },
  { en: 'No Executive Standby requests yet.', id: 'Belum ada pengajuan Executive Standby.', ko: '임원 대기 요청이 없습니다.' },
  { en: 'Submit to Head of WS', id: 'Ajukan ke Head of WS', ko: 'Head of WS에 제출' },
  { en: 'Activate Standby Block', id: 'Aktifkan Blok Standby', ko: '대기 차단 활성화' },
  { en: 'Executive Standby activated! Driver & vehicle are now blocked.', id: 'Executive Standby aktif! Driver & mobil otomatis diblokir.', ko: '임원 대기가 활성화되었습니다! 기사 및 차량이 차단되었습니다.' },
  { en: 'Executive Standby submitted! Awaiting Head of WS approval.', id: 'Pengajuan Executive Standby terkirim! Menunggu persetujuan Head of WS.', ko: '임원 대기 요청이 제출되었습니다! Head of WS 승인 대기 중.' },
  { en: 'Executive Standby request rejected.', id: 'Pengajuan Executive Standby ditolak.', ko: '임원 대기 요청이 거절되었습니다.' },
  { en: 'Executive Standby released! Driver & vehicle are active again.', id: 'Executive Standby selesai! Driver & mobil kembali aktif.', ko: '임원 대기가 해제되어 기사 및 차량이 다시 활성화되었습니다.' },
  { en: 'Over-Limit claim submitted! Forwarded to Head of WS for approval.', id: 'Klaim Over-Limit terkirim! Diteruskan ke Head of WS untuk persetujuan.', ko: '한도 초과 청구가 제출되어 Head of WS로 전달되었습니다.' },
  { en: 'Over-Limit claim approved by Head of WS! Ready for FM verification.', id: 'Klaim Over-Limit disetujui Head of WS! Siap diverifikasi FM.', ko: 'Head of WS가 한도 초과 청구를 승인했습니다! FM 확인 대기 중.' },
  { en: 'Over-Limit claim rejected by Head of WS.', id: 'Klaim Over-Limit ditolak oleh Head of WS.', ko: 'Head of WS가 한도 초과 청구를 거절했습니다.' },
  { en: 'Requires Head of WS approval. Automatically blocks driver & dedicated vehicle together and enables flexible Standby expense claims.', id: 'Wajib persetujuan Head of WS. Otomatis memblokir driver & mobil bersamaan serta membuka klaim biaya standby fleksibel.', ko: 'Head of WS 승인이 필요합니다. 기사 및 전용 차량이 함께 차단되며 유연한 대기 경비 청구가 활성화됩니다.' },
  { en: 'Automatically blocks driver & dedicated vehicle together and enables flexible Standby expense claims.', id: 'Otomatis memblokir driver & mobil bersamaan serta membuka klaim biaya standby fleksibel.', ko: '기사 및 전용 차량이 함께 차단되며 유연한 대기 경비 청구가 활성화됩니다.' },
  { en: 'Claims exceeding this limit will be flagged Over-Limit for Head of WS approval.', id: 'Klaim melebihi limit tetap bisa diajukan dengan flag Over-Limit untuk persetujuan Head of WS.', ko: '한도 초과 청구는 한도 초과로 표시되어 Head of WS 승인을 받게 됩니다.' },
  { en: 'Standby purpose is required.', id: 'Keperluan Executive Standby wajib diisi.', ko: '대기 사유는 필수입니다.' },
  { en: 'Please enter a valid expense limit.', id: 'Masukkan nominal limit biaya yang valid.', ko: '유효한 경비 한도를 입력해 주세요.' },
  { en: 'Limit updated', id: 'Limit diperbarui', ko: '한도 업데이트됨' },
  { en: 'View Schedule', id: 'Lihat Jadwal', ko: '일정 보기' },
  { en: 'Location permission is blocked in your browser. Please allow GPS access in site settings.', id: 'Izin lokasi diblokir oleh browser. Mohon aktifkan izin GPS di pengaturan situs Chrome.', ko: '브라우저에서 위치 권한이 차단되었습니다. 사이트 설정에서 GPS를 허용해 주세요.' },
  { en: 'Unable to read GPS position. Please make sure device Location/GPS is turned on.', id: 'Gagal membaca posisi GPS. Pastikan Lokasi/GPS HP dalam keadaan aktif.', ko: 'GPS 위치를 읽을 수 없습니다. 기기의 위치/GPS가 켜져 있는지 확인해 주세요.' },
  { en: 'Need to block driver & car together for Executive Escort with a Standby Expense Limit?', id: 'Perlu memblokir driver & mobil bersamaan untuk Executive Escort dengan Limit Biaya Standby?', ko: '임원 의전을 위해 기사와 차량을 함께 차단하고 대기 경비 한도를 설정하시겠습니까?' },
  { en: 'Open Executive Standby Request (Head of WS)', id: 'Ajukan Executive Standby (Persetujuan Head of WS)', ko: '임원 대기 요청 열기 (Head of WS 승인)' },
  // Operational Funds (Dana Operasional) — Rp 2,500,000 / week per driver
  { en: 'Operational Funds', id: 'Dana Operasional', ko: '운영 자금' },
  { en: 'Operational Funds Claim', id: 'Klaim Dana Operasional', ko: '운영 자금 지출 등록' },
  { en: 'Operational Funds approved!', id: 'Dana Operasional disetujui!', ko: '운영 자금이 승인되었습니다!' },
  { en: 'Operational Funds claim rejected & balance refunded.', id: 'Klaim ditolak & saldo dikembalikan ke Dana Operasional.', ko: '청구가 거절되어 운영 자금이 환불되었습니다.' },
  { en: 'No Operational Funds claims yet.', id: 'Belum ada transaksi Dana Operasional.', ko: '운영 자금 내역이 없습니다.' },
  { en: 'Weekly Budget', id: 'Pagu Mingguan', ko: '주간 예산' },
  { en: 'Weekly Spent', id: 'Terpakai Minggu Ini', ko: '주간 사용액' },
  { en: 'Weekly Top-Up', id: 'Top-Up Minggu Ini', ko: '주간 충전액' },
  { en: 'Low Balance', id: 'Saldo Menipis', ko: '잔액 부족' },
  { en: 'Balance below Rp 500.000 — request Top-Up from FM', id: 'Saldo di bawah Rp 500.000 — ajukan Top-Up ke FM', ko: '잔액이 Rp 500,000 미만입니다 — FM에 충전을 요청하세요' },
  { en: 'Request Top-Up', id: 'Ajukan Top-Up', ko: '충전 요청' },
  { en: 'Top-Up', id: 'Top-Up', ko: '충전' },
  { en: 'Top-Up Requests', id: 'Pengajuan Top-Up', ko: '충전 요청' },
  { en: 'Assign Top-Up', id: 'Isi Dana Operasional', ko: '운영 자금 충전' },
  { en: 'Add Amount (+)', id: 'Tambah Saldo (+)', ko: '금액 추가 (+)' },
  { en: 'Set Balance (=)', id: 'Tetapkan Saldo (=)', ko: '잔액 설정 (=)' },
  { en: 'Top-Up Amount (Rp)', id: 'Nominal Top-Up (Rp)', ko: '충전 금액 (Rp)' },
  { en: 'New Balance (Rp)', id: 'Saldo Baru (Rp)', ko: '새 잔액 (Rp)' },
  { en: 'Submit Top-Up Request', id: 'Kirim Pengajuan Top-Up', ko: '충전 요청 제출' },
  { en: 'Top-Up request submitted for FM approval.', id: 'Pengajuan Top-Up terkirim untuk persetujuan FM.', ko: '충전 요청이 FM 승인을 위해 제출되었습니다.' },
  { en: 'Top-Up approved & credited to Operational Funds!', id: 'Top-Up disetujui & ditambahkan ke Dana Operasional!', ko: '충전이 승인되어 운영 자금에 반영되었습니다!' },
  { en: 'Top-Up exceeds Rp 2.500.000/week — forwarded to Head of WS for approval.', id: 'Top-Up melebihi Rp 2.500.000/minggu — diteruskan ke Head of WS untuk persetujuan.', ko: '주간 한도 Rp 2,500,000 초과 — Head of WS 승인으로 전달되었습니다.' },
  { en: 'Top-Up request rejected.', id: 'Pengajuan Top-Up ditolak.', ko: '충전 요청이 거절되었습니다.' },
  { en: 'Exceeds Rp 2.5M/week — requires Head of WS approval', id: 'Melebihi Rp 2,5 jt/minggu — wajib persetujuan Head of WS', ko: '주간 Rp 250만 초과 — Head of WS 승인 필요' },
  { en: 'Awaiting Head of WS (> Rp 2.5M/wk)', id: 'Menunggu Head of WS (> Rp 2,5 jt/mgg)', ko: 'Head of WS 승인 대기 (> 주간 250만)' },
  { en: 'Approve Top-Up (HWS)', id: 'Setujui Top-Up (HWS)', ko: '충전 승인 (HWS)' },
  { en: 'No Top-Up requests yet.', id: 'Belum ada pengajuan Top-Up.', ko: '충전 요청이 없습니다.' },
  { en: 'Driver Proposal', id: 'Pengajuan Driver', ko: '기사 요청' },
  { en: 'FM Direct', id: 'Langsung FM', ko: 'FM 직접 배정' },
  { en: 'Ledger', id: 'Mutasi', ko: '거래 내역' },
  { en: 'Operational Funds Ledger', id: 'Mutasi Dana Operasional', ko: '운영 자금 거래 내역' },
  { en: 'No ledger transactions yet.', id: 'Belum ada mutasi Dana Operasional.', ko: '거래 내역이 없습니다.' },
  { en: 'Fare Assignment', id: 'Penetapan Tarif', ko: '요금 배정' },
  { en: 'Fare Assignment Required', id: 'Wajib Fare Assignment', ko: '요금 배정 필요' },
  { en: 'No Fare Assignment Required', id: 'Tanpa Fare Assignment', ko: '요금 배정 불필요' },
  { en: 'Assign Fare & Approve', id: 'Tetapkan Tarif & Setujui', ko: '요금 확정 및 승인' },
  { en: 'Assigned Fare (Rp)', id: 'Tarif Disetujui FM (Rp)', ko: 'FM 확정 요금 (Rp)' },
  { en: 'Submitted Fare', id: 'Nominal Diajukan', ko: '제출 금액' },
  { en: 'Fare Confirmed', id: 'Tarif Ditetapkan', ko: '요금 확정됨' },
  { en: 'Unofficial Parking (No Receipt)', id: 'Parkir Liar (Tanpa Struk)', ko: '비공식 주차 (영수증 없음)' },
  { en: 'Official Parking', id: 'Parkir Resmi', ko: '공식 주차' },
  { en: 'Receipt photo is required for this category.', id: 'Foto struk wajib diunggah untuk kategori ini.', ko: '이 항목은 영수증 사진이 필수입니다.' },
  { en: 'Optional for Gas / EV / Maintenance', id: 'Opsional untuk BBM / EV / Servis', ko: '주유/충전/정비는 선택 사항' },
  { en: 'Driver Claim', id: 'Catat Biaya', ko: '지출 등록' },
  { en: 'FM Approval Required', id: 'Wajib Persetujuan FM', ko: 'FM 승인 필수' },
  { en: 'Approved Amount (Rp)', id: 'Nominal Disetujui (Rp)', ko: '승인 금액 (Rp)' },
  { en: 'Trip Log & Operational Funds', id: 'Riwayat Perjalanan & Dana Operasional', ko: '운행 기록 및 운영 자금' },
  { en: 'Claim deleted.', id: 'Klaim berhasil dihapus.', ko: '청구가 삭제되었습니다.' },
  // In-Trip Quick Stops (Warung / Indomaret / Outlet) & Parkir Liar Stop Verification
  { en: 'Log Stop', id: 'Catat Singgah', ko: '경유지 기록' },
  { en: 'Quick Stop', id: 'Singgah Singkat', ko: '단기 정차' },
  { en: 'Quick Stops', id: 'Riwayat Singgah', ko: '경유 정차 기록' },
  { en: 'Resume Trip', id: 'Lanjut Perjalanan', ko: '운행 재개' },
  { en: 'Active Stop', id: 'Sedang Singgah', ko: '정차 중' },
  { en: 'Stop Category', id: 'Jenis Tempat Singgah', ko: '정차 유형' },
  { en: 'Outlet / Place Name', id: 'Nama Toko / Lokasi Singgah', ko: '매장 / 정차 위치명' },
  { en: 'Storefront / Stop Photo (Optional)', id: 'Foto Lokasi / Toko (Opsional)', ko: '매장 / 정차 사진 (선택)' },
  { en: 'No Parking Cost', id: 'Tanpa Biaya Parkir', ko: '주차비 없음' },
  { en: 'Unofficial Parking / Parking', id: 'Ada Parkir Liar / Parkir', ko: '비공식/유료 주차 있음' },
  { en: 'Confirm Stop', id: 'Konfirmasi Singgah', ko: '정차 확인' },
  { en: 'Passenger Confirmed', id: 'Dikonfirmasi Penumpang', ko: '탑승객 확인됨' },
  { en: 'GPS Only', id: 'GPS Saja', ko: 'GPS만 확인' },
  { en: 'View Stop Photo', id: 'Lihat Foto Lokasi', ko: '정차 사진 보기' },
  { en: 'Quick stop recorded with GPS & timestamp!', id: 'Singgah singkat tercatat dengan GPS & waktu!', ko: 'GPS 및 시간과 함께 단기 정차가 기록되었습니다!' },
  { en: 'Journey resumed! Stop duration & parking recorded.', id: 'Perjalanan dilanjutkan! Durasi singgah & parkir tercatat.', ko: '운행이 재개되었습니다! 정차 시간 및 주차비가 기록되었습니다.' },
  { en: 'Journey resumed! Stop duration recorded.', id: 'Perjalanan dilanjutkan! Durasi singgah tercatat.', ko: '운행이 재개되었습니다! 정차 시간이 기록되었습니다.' },
  { en: 'Stop confirmed! Fleet Manager can now see your verification.', id: 'Singgah dikonfirmasi! Fleet Manager kini melihat verifikasi Anda.', ko: '정차가 확인되었습니다! 차량 관리자에게 표시됩니다.' },
  { en: 'Open GPS Pin', id: 'Buka Titik GPS', ko: 'GPS 위치 열기' },
  // 5 Enterprise Fleet Features (Ganjil-Genap, Compliance/Pre-Trip, e-Toll & Efficiency, Duty/Overtime, SOS & Ratings)
  { en: 'Jakarta Ganjil-Genap Active', id: 'Ganjil-Genap Jakarta Aktif', ko: '자카르타 홀짝제 적용 시간' },
  { en: 'EV Exempt', id: 'Bebas Ganjil-Genap (EV)', ko: '전기차 면제 (EV)' },
  { en: 'Ganjil-Genap Mismatch', id: 'Plat Tidak Sesuai Ganjil-Genap', ko: '홀짝제 번호 불일치' },
  { en: 'Compliance & Service Watchdog', id: 'Pengawas Dokumen & Servis', ko: '문서 만료 및 정비 알림' },
  { en: 'Daily Pre-Trip Check', id: 'Cek Kendaraan Harian', ko: '일일 운행 전 점검' },
  { en: 'Pre-Trip Check Done', id: 'Cek Harian Selesai', ko: '일일 점검 완료' },
  { en: 'All OK — Pass', id: 'Semua Aman — Lulus', ko: '모두 정상 — 통과' },
  { en: 'Issue Flagged', id: 'Ada Kendala', ko: '문제 발견' },
  { en: 'Tires', id: 'Ban', ko: '타이어' },
  { en: 'Lights', id: 'Lampu', ko: '조명' },
  { en: 'Brakes', id: 'Rem', ko: '브레이크' },
  { en: 'AC & Cleanliness', id: 'AC & Kebersihan', ko: '에어컨 및 청결' },
  { en: 'e-Toll Card Ready', id: 'Kartu e-Toll Siap', ko: 'e-Toll 카드 준비' },
  { en: 'e-Toll Card', id: 'Kartu e-Toll', ko: 'e-Toll 카드' },
  { en: 'e-Toll Balance', id: 'Saldo e-Toll', ko: 'e-Toll 잔액' },
  { en: 'Update e-Toll', id: 'Kelola e-Toll', ko: 'e-Toll 관리' },
  { en: 'Top-Up e-Toll', id: 'Isi Saldo e-Toll', ko: 'e-Toll 충전' },
  { en: 'Log Toll Usage', id: 'Catat Pemakaian Tol', ko: '통행료 사용 기록' },
  { en: 'Department Cost Allocation', id: 'Alokasi Biaya per Departemen', ko: '부서별 비용 배분' },
  { en: 'Fuel / EV Efficiency', id: 'Efisiensi BBM / EV', ko: '연비 / 전비 효율' },
  { en: 'Download Monthly CSV', id: 'Unduh CSV Bulanan', ko: '월간 CSV 다운로드' },
  { en: 'Driver Duty & Overtime', id: 'Jam Kerja & Lembur Driver', ko: '기사 근무 및 초과근무' },
  { en: 'Download Overtime CSV', id: 'Unduh CSV Lembur', ko: '초과근무 CSV 다운로드' },
  { en: 'Duty Today', id: 'Tugas Hari Ini', ko: '오늘 근무' },
  { en: 'High Fatigue', id: 'Kelelahan Tinggi', ko: '피로 주의' },
  { en: 'Emergency SOS', id: 'Darurat SOS', ko: '긴급 SOS' },
  { en: 'Report Breakdown / SOS', id: 'Laporkan Darurat / Mogok', ko: '고장 / 긴급 SOS 신고' },
  { en: 'Active SOS Alert', id: 'Peringatan SOS Aktif', ko: '긴급 SOS 알림 활성' },
  { en: 'Acknowledge', id: 'Konfirmasi Terima', ko: '접수 확인' },
  { en: 'Resolve', id: 'Selesaikan', ko: '해결 완료' },
  { en: 'Rate Your Trip', id: 'Beri Penilaian Perjalanan', ko: '운행 평가하기' },
  { en: 'Submit Rating', id: 'Kirim Penilaian', ko: '평가 제출' },
  { en: 'Trip Rated', id: 'Sudah Dinilai', ko: '평가 완료' },
  { en: 'On-Time', id: 'Tepat Waktu', ko: '정시 운행' },
  { en: 'Safe Driving', id: 'Berkendara Aman', ko: '안전 운전' },
  { en: 'Clean Car', id: 'Mobil Bersih', ko: '차량 청결' },
  { en: 'AC Issue', id: 'Masalah AC', ko: '에어컨 문제' },
  { en: 'Maintenance Needed', id: 'Perlu Servis', ko: '정비 필요' },
  { en: 'Emergency alert sent to Fleet Manager & Head of WS!', id: 'Peringatan darurat terkirim ke Fleet Manager & Head of WS!', ko: '차량 관리자 및 Head of WS에 긴급 알림이 전송되었습니다!' },
  { en: 'Thank you for your feedback!', id: 'Terima kasih atas penilaian Anda!', ko: '소중한 평가 감사합니다!' },
  { en: 'Daily pre-trip check saved!', id: 'Cek kendaraan harian tersimpan!', ko: '일일 운행 전 점검이 저장되었습니다!' },
  { en: 'Odd-Even Exempt (EV)', id: 'Bebas Ganjil-Genap (EV)', ko: '홀짝제 면제 (전기차 EV)' },
  { en: 'Odd-Even Exempt', id: 'Bebas Ganjil-Genap', ko: '홀짝제 면제' },
  { en: 'Odd / Even', id: 'Ganjil / Genap', ko: '홀수 / 짝수' },
  { en: 'Odd', id: 'Ganjil (Odd)', ko: '홀수 (Ganjil)' },
  { en: 'Even', id: 'Genap (Even)', ko: '짝수 (Genap)' },
  { en: 'Auto from Plate', id: 'Otomatis dari Plat', ko: '번호판 자동 인식' },
  { en: 'Odd Match', id: 'Sesuai Ganjil', ko: '홀수 일치' },
  { en: 'Even Match', id: 'Sesuai Genap', ko: '짝수 일치' },
  { en: 'Download Android APK', id: 'Unduh Aplikasi Android (APK)', ko: 'Android APK 다운로드' },
  { en: 'Android APK (Background GPS & Loud Pop-Up)', id: 'Aplikasi Android APK (GPS Layar Mati & Alarm Pop-Up)', ko: 'Android APK (화면 꺼짐 GPS 및 대형 팝업 알림)' },
  { en: 'Keeps Driver GPS active even with screen off and rings loud pop-up alerts for all users.', id: 'Menjaga GPS Driver tetap menyala walau layar HP mati & membunyikan notifikasi pop-up nyaring.', ko: '화면이 꺼져도 기사 GPS를 유지하고 모든 사용자에게 강력한 팝업 알림을 울립니다.' },
  { en: 'Test Pop-Up & Loud Alarm (3s)', id: 'Tes Pop-Up & Alarm Nyaring (3 dtk)', ko: '팝업 및 대형 알람 테스트 (3초 후)' },
  { en: 'Check App Update', id: 'Cek Update Aplikasi', ko: '앱 업데이트 확인' },
  { en: 'Choose an app', id: 'Pilih Aplikasi', ko: '앱 선택' },
  { en: 'Other Apps', id: 'Lainnya', ko: '기타 앱' },
  { en: 'Copy', id: 'Salin', ko: '복사' },
  { en: 'Approved Departure Time', id: 'Waktu Berangkat Disetujui', ko: '승인된 출발 시간' },
  { en: 'Approved Return Time', id: 'Waktu Kembali Disetujui', ko: '승인된 복귀 시간' },
  { en: '~5 min driver mobilization to front lobby', id: 'Estimasi ~5 menit mobilisasi driver ke lobby depan', ko: '기사 로비 이동 약 5분 소요' },
  { en: 'Lock your phone screen within 3 seconds to preview the full-screen alarm.', id: 'Kunci layar HP dalam 3 detik untuk melihat pratinjau alarm layar penuh.', ko: '전체 화면 알람을 미리 보려면 3초 이내에 화면을 잠그세요.' },
  { en: 'Battery Optimization Settings', id: 'Pengaturan Baterai Latar Belakang', ko: '백그라운드 배터리 설정' },
  { en: 'Native Android APK Connected', id: 'Aplikasi Android (APK) Aktif', ko: 'Android APK 연결됨' },
  { en: 'App Settings', id: 'Pengaturan Aplikasi', ko: '앱 설정' },
  { en: 'Language, appearance, alerts, & app setup', id: 'Bahasa, tampilan, notifikasi, & pemasangan aplikasi', ko: '언어, 화면 테마, 알림 및 앱 설치 설정' },
  { en: 'Manage language, theme, alerts & session', id: 'Atur bahasa, tema, notifikasi & sesi login', ko: '언어, 테마, 알림 및 로그인 세션 관리' },
  { en: 'Session & Security', id: 'Sesi & Keamanan', ko: '세션 및 보안' },
  { en: 'Auto Sign-Out After 9 Hours Inactivity', id: 'Keluar Otomatis Setelah 9 Jam Tidak Aktif', ko: '9시간 미사용 시 자동 로그아웃' },
  { en: 'Your session stays active across the 9-hour workday (07:00–16:00) so you never miss reminders, and locks after 9 hours of inactivity.', id: 'Sesi Anda tetap aktif sepanjang 9 jam jam kerja (07.00–16.00) agar pengingat booking selalu masuk, dan otomatis keluar setelah 9 jam tidak aktif.', ko: '근무 시간(07:00~16:00, 9시간) 동안 예약 알림을 놓치지 않도록 유지되며, 9시간 미사용 시 자동으로 로그아웃됩니다.' },
  { en: 'Driver Session Stays Signed In', id: 'Sesi Driver Tetap Masuk (Permanen)', ko: '기사 계정 로그인 유지' },
  { en: 'Your Driver account stays signed in continuously until you sign out manually.', id: 'Akun Driver Anda tetap login secara permanen sampai Anda menekan tombol keluar sendiri.', ko: '기사 계정은 직접 로그아웃할 때까지 로그인 상태가 계속 유지됩니다.' },
  { en: 'Always signed in until manual sign-out', id: 'Tetap masuk sampai keluar manual', ko: '직접 로그아웃할 때까지 로그인 유지' },
  { en: 'Auto sign-out after 9 hours idle', id: 'Keluar otomatis setelah 9 jam diam', ko: '9시간 미사용 시 자동 로그아웃' },
  { en: 'Session expired after 9 hours of inactivity. Please sign in again.', id: 'Sesi berakhir setelah 9 jam tidak aktif. Silakan masuk kembali.', ko: '9시간 동안 활동이 없어 세션이 만료되었습니다. 다시 로그인해 주세요.' },
  { en: 'App Installation', id: 'Pemasangan Aplikasi', ko: '앱 설치' },
  { en: 'Installed App', id: 'Aplikasi Terpasang', ko: '설치된 앱' },
  { en: 'Stay updated effortlessly with automatic background checks.', id: 'Pembaruan versi dicek otomatis secara berkala.', ko: '백그라운드에서 최신 버전을 자동으로 확인합니다.' },
  { en: 'Notification Test Center (Admin)', id: 'Pusat Tes Notifikasi (Admin)', ko: '알림 테스트 센터 (관리자)' },
  { en: 'Test all notification types, alarm ringing & content', id: 'Uji semua jenis notifikasi, bunyi alarm & isi pesan', ko: '모든 알림 유형, 알람 및 내용 테스트' },
  { en: 'Test Notifications', id: 'Tes Notifikasi', ko: '알림 테스트' },
  { en: 'Immediate (0s)', id: 'Langsung (0 dtk)', ko: '즉시 (0초)' },
  { en: 'Lock Screen Test (5s)', id: 'Tes Layar Kunci (5 dtk)', ko: '잠금 화면 테스트 (5초)' },
  { en: 'Silence Active Alarm', id: 'Matikan Alarm Aktif', ko: '활성 알람 음소거' },
  { en: 'Alarm Ringing — Tap to Silence', id: 'Alarm Berbunyi — Ketuk untuk Mematikan', ko: '알람 울리는 중 — 탭하여 음소거' },
  { en: 'Send Test', id: 'Kirim Tes', ko: '테스트 전송' },
  { en: 'Preview Content', id: 'Pratinjau Isi', ko: '내용 미리보기' },
  { en: 'Continuous Alarm (Tier 1)', id: 'Alarm Terus-Menerus (Tier 1)', ko: '연속 알람 (Tier 1)' },
  { en: 'Standard Banner (Tier 2)', id: 'Banner Standar (Tier 2)', ko: '일반 배너 (Tier 2)' },
  { en: 'All Types', id: 'Semua Jenis', ko: '전체 유형' },
  { en: 'Lock your phone screen or switch apps within 5 seconds to verify background / lock-screen delivery.', id: 'Kunci layar HP atau pindah aplikasi dalam 5 detik untuk menguji notifikasi latar belakang / layar kunci.', ko: '백그라운드/잠금 화면 알림을 확인하려면 5초 이내에 화면을 잠그거나 다른 앱으로 전환하세요.' },
  { en: 'Content Preview', id: 'Pratinjau Konten', ko: '알림 내용 미리보기' },
  { en: 'Main Road', id: 'Jalan Utama', ko: '간선도로' },
  { en: 'Check Route', id: 'Cek Rute', ko: '노선 확인' },
  { en: 'Order Seat', id: 'Pesan Kursi', ko: '좌석 예약' },
  { en: 'Ticket & Board', id: 'Tiket & Jadwal', ko: '탑승권 및 시간표' },
  { en: 'PIC Shuttle Console', id: 'Konsol PIC Shuttle', ko: '셔틀 PIC 콘솔' },
  { en: 'Main-road & toll-exit pick-up / drop-off only', id: 'Jemput & turun hanya di jalan utama / pintu tol', ko: '간선도로 및 톨게이트 정류장만 승하차 가능' },
  { en: 'Does the Shuttle Bus pass my destination?', id: 'Apakah Bus Shuttle melewati tujuan saya?', ko: '셔틀버스가 내 목적지를 경유하나요?' },
  { en: 'Yes, Shuttle Bus passes this point!', id: 'Ya, Bus Shuttle melewati titik ini!', ko: '네, 셔틀버스가 해당 정류장을 경유합니다!' },
  { en: 'Order This Stop', id: 'Pesan Titik Ini', ko: '이 정류장 예약하기' },
  { en: 'Order Shuttle Bus Seat', id: 'Pesan Kursi Shuttle Bus', ko: '셔틀버스 좌석 예약' },
  { en: 'Select Departure Wave', id: 'Pilih Gelombang Keberangkatan', ko: '출발 시간대 선택' },
  { en: 'Main-Road Pick-Up Point', id: 'Titik Jemput Jalan Utama', ko: '간선도로 승차 정류장' },
  { en: 'Main-Road Drop-Off Point', id: 'Titik Turun Jalan Utama', ko: '간선도로 하차 정류장' },
  { en: 'Confirm Shuttle Seat Order', id: 'Konfirmasi Pesanan Kursi Shuttle', ko: '셔틀 좌석 예약 확정' },
  { en: 'Update My Shuttle Order', id: 'Perbarui Pesanan Shuttle Saya', ko: '셔틀 예약 수정' },
  { en: 'Cancel Order', id: 'Batalkan Pesanan', ko: '예약 취소' },
  { en: 'My Shuttle Tickets', id: 'Tiket Shuttle Saya', ko: '내 셔틀 탑승권' },
  { en: 'Track Bus Live GPS', id: 'Lacak GPS Bus Langsung', ko: '버스 실시간 GPS 추적' },
  { en: 'Print / Save Schedule PDF', id: 'Cetak / Simpan Jadwal PDF', ko: '운행 시간표 PDF 인쇄/저장' },
  { en: 'PIC Shuttle Bus Dispatch Console', id: 'Konsol Dispatch Shuttle Bus PIC', ko: 'PIC 셔틀버스 배차 콘솔' },
  { en: 'Auto-Draft & Schedule Board', id: 'Auto-Draft & Papan Jadwal', ko: '자동 편성 및 배차판' },
  { en: 'Live Bus GPS', id: 'GPS Bus Langsung', ko: '실시간 버스 GPS' },
  { en: 'Buses & Bus Drivers', id: 'Bus & Akun Supir Bus', ko: '버스 및 버스 기사 계정' },
  { en: 'Main-Road Stops', id: 'Titik Jalan Utama', ko: '간선도로 정류장' },
  { en: 'Auto-Draft Schedule', id: 'Susun Jadwal Otomatis', ko: '자동 배차 생성' },
  { en: 'Publish & Notify', id: 'Publikasikan & Notifikasi', ko: '시간표 확정 및 알림 발송' },
  { en: 'Download Poster (.PNG)', id: 'Unduh Poster (.PNG)', ko: '포스터 이미지 저장 (.PNG)' },
  { en: 'Separate Bus Driver Logins', id: 'Akun Login Terpisah Supir Bus', ko: '전용 버스 기사 로그인 계정' },
  { en: 'Create Bus Driver Login', id: 'Buat Akun Supir Bus', ko: '버스 기사 계정 생성' },
  { en: 'Start Shuttle Trip', id: 'Mulai Perjalanan Shuttle', ko: '셔틀 운행 시작' },
  { en: 'Mark Reached', id: 'Tandai Sampai', ko: '정류장 도착' },
  { en: 'Reached', id: 'Tiba', ko: '도착 완료' },
  { en: 'GPS Online', id: 'GPS Aktif', ko: 'GPS 온라인' },
  { en: 'GPS Standby', id: 'GPS Siaga', ko: 'GPS 대기' },
  { en: 'My Assigned Shuttle Runs', id: 'Jadwal Tugas Bus Saya', ko: '내 배정 셔틀 노선' },
  { en: 'To Work', id: 'Berangkat', ko: '출근' },
  { en: 'Go Home', id: 'Pulang', ko: '퇴근' },
  { en: '1 Seat / Account', id: '1 Kursi / Akun', ko: '계정당 1석' },
  { en: 'Check Route', id: 'Cek Jurusan', ko: '노선 확인' },
  { en: 'My Location', id: 'Lokasi Saya', ko: '내 위치' },
  { en: 'Book 1 Seat on This Bus', id: 'Pesan 1 Kursi Bus Ini', ko: '이 버스 1석 예약' },
  { en: 'Recommended Bus for You', id: 'Saran Bus untuk Anda Pesan', ko: '추천 셔틀버스 노선' },
  { en: 'Find Bus by Address', id: 'Cari Bus dari Alamat', ko: '주소로 버스 찾기' },
  { en: 'Select This Stop', id: 'Pilih Titik Ini', ko: '이 정류장 선택' },
  { en: 'OT Schedule: ACTIVE', id: 'Jadwal OT: AKTIF', ko: 'OT 일정: 활성' },
  { en: 'Enable OT Schedule (19:00)', id: 'Aktifkan Jadwal OT (19:00)', ko: 'OT 일정 활성화 (19:00)' },
  { en: 'Merge Threshold (< Pax)', id: 'Batas Gabung (< Org)', ko: '노선 통합 기준 (< 명)' },
  { en: 'OT Active', id: 'OT Aktif', ko: 'OT 활성' },
  { en: 'OT / >7 Pax', id: 'OT / >7 Org', ko: 'OT / 7명 초과' },
  { en: 'OT Schedule Active (PIC)', id: 'Jadwal OT Aktif (PIC)', ko: 'OT 일정 활성 (PIC)' },
  { en: 'BUS DEPARTURE SCHEDULE', id: 'JADWAL KEBERANGKATAN BUS', ko: '셔틀버스 출발 시간표' },
  { en: 'BUS NO.', id: 'NO BUS', ko: '버스 번호' },
  { en: 'BUS ROUTE', id: 'RUTE BUS', ko: '버스 노선' },
  { en: 'STATUS', id: 'STATUS', ko: '상태' },
  { en: 'Main Road', id: 'Jalan Utama', ko: '간선도로' },
  { en: 'Toll Exit', id: 'Pintu Tol', ko: '톨게이트' },
  { en: 'Direct Stop', id: 'Titik Langsung', ko: '직접 정류장' },
  { en: 'Check Home Area / Destination & Bus Route Suggestion', id: 'Cek Daerah Rumah / Tujuan & Saran Jurusan Bus', ko: '자택/목적지 확인 및 셔틀버스 노선 추천' },
  { en: 'Type your housing complex, district, or landmark. The app automatically checks if a shuttle route passes nearby and recommends the best bus.', id: 'Ketik perumahan, kelurahan, atau landmark tujuan Anda. Aplikasi otomatis mengecek apakah jalur bus melewatinya dan menyarankan bus jurusan terdekat.', ko: '주거단지, 지역명 또는 랜드마크를 입력하세요. 셔틀 노선 경유 여부를 확인하고 가장 적합한 버스를 자동으로 추천합니다.' },
  { en: 'Type destination, e.g. Grand Wisata, Summarecon Bekasi, Galaxy, Depsos...', id: 'Ketik tujuan, cth: Grand Wisata, Summarecon Bekasi, Galaxy, Depsos...', ko: '목적지 입력 (예: Grand Wisata, Summarecon Bekasi, Galaxy, Depsos...)' },
  { en: 'Or pick an approved main-road pick-up / drop-off stop directly to check routes', id: 'Atau pilih langsung titik jemput / drop-off jalan utama untuk cek rute', ko: '또는 승인된 간선도로 정류장을 직접 선택하여 노선 확인' },
  { en: 'Select approved main-road stop', id: 'Pilih titik jalan utama yang disetujui', ko: '승인된 간선도로 정류장 선택' },
  { en: 'Directly Served by Shuttle Bus!', id: 'Dilalui Langsung oleh Bus Shuttle!', ko: '셔틀버스 직접 경유 정류장입니다!' },
  { en: 'Your Area Is Near a Shuttle Bus Route!', id: 'Daerah Anda Dekat Jalur Bus Shuttle!', ko: '셔틀버스 노선 인근 지역입니다!' },
  { en: 'Buses Stay on Main Roads — Nearest Main-Road Stop Recommended', id: 'Bus Tidak Masuk Jalan Kecil — Disarankan Titik Jalan Utama Terdekat', ko: '버스는 좁은 도로에 진입하지 않습니다 — 가장 가까운 간선도로 정류장 추천' },
  { en: 'Outside Direct Shuttle Bus Coverage (>15 km)', id: 'Di Luar Jangkauan Langsung Jalur Bus (>15 km)', ko: '셔틀버스 직접 운행 범위 밖 (>15 km)' },
  { en: 'Location not found — try typing a district or housing area in Bekasi, Cikarang, Karawang, or Jakarta.', id: 'Lokasi belum ditemukan — coba ketik nama kecamatan/perumahan di Bekasi, Cikarang, Karawang, atau Jakarta.', ko: '위치를 찾을 수 없습니다 — 브카시, 치카랑, 카라왕 또는 자카르타 지역명을 입력해 보세요.' },
  { en: 'Detected Location', id: 'Lokasi Terdeteksi', ko: '감지된 위치' },
  { en: 'Nearest Shuttle Stop (Alternative)', id: 'Titik Shuttle Terdekat (Alternatif)', ko: '가장 가까운 셔틀 정류장 (대안)' },
  { en: 'Recommended Drop-Off Stop', id: 'Titik Turun Disarankan', ko: '추천 하차 정류장' },
  { en: 'Recommended Pick-Up Stop', id: 'Titik Jemput Disarankan', ko: '추천 승차 정류장' },
  { en: 'Directly on approved main-road stop', id: 'Tepat di titik jalan utama', ko: '승인된 간선도로 정류장 위치' },
  { en: 'min from SEIN-P', id: 'menit dari SEIN-P', ko: '분 (SEIN-P 기준)' },
  { en: 'Pick-Up / Drop-Off Stops Served by This Route', id: 'Titik Jemput / Turun yang Dilalui Jurusan Ini', ko: '이 노선이 경유하는 승하차 정류장' },
  { en: 'Active Bus Schedules Today Passing This Stop', id: 'Jadwal Bus Aktif Hari Ini yang Melewati Titik Ini', ko: '오늘 이 정류장을 경유하는 활성 버스 일정' },
  { en: 'Other Nearby Bus Routes & Main-Road Stops', id: 'Alternatif Bus / Titik Jalan Utama Lainnya', ko: '기타 인근 버스 노선 및 간선도로 정류장' },
  { en: 'All Approved Pick-Up / Drop-Off Stops by Corridor', id: 'Daftar Semua Titik Jemput / Drop-Off per Koridor', ko: '노선별 전체 승하차 정류장 목록' },
  { en: 'Tap any stop below to preview its bus route on the map and see which bus serves it.', id: 'Ketuk salah satu titik di bawah untuk melihat jalur bus di peta dan jurusan yang melaluinya.', ko: '아래 정류장을 누르면 지도에 버스 경로와 해당 노선이 표시됩니다.' },
  { en: 'Pick-up & drop-off are strictly on main roads / toll exits. Maximum 1 seat per account.', id: 'Titik jemput & turun hanya di jalan utama / pintu tol. Maksimal 1 bangku per akun.', ko: '승하차는 간선도로/톨게이트 정류장에서만 가능합니다. 계정당 최대 1석.' },
  { en: 'Maximum 1 seat per account', id: 'Maksimal 1 kursi per akun', ko: '계정당 최대 1석' },
  { en: 'Please type your home / destination area or select a main-road stop first.', id: 'Ketik nama daerah rumah / tujuan Anda atau pilih titik jalan utama terlebih dahulu.', ko: '자택/목적지 지역명을 입력하거나 간선도로 정류장을 먼저 선택하세요.' },
  { en: 'Shuttle order updated', id: 'Pesanan shuttle diperbarui', ko: '셔틀 예약이 수정되었습니다' },
  { en: 'Awaiting PIC Draft', id: 'Menunggu Draft PIC', ko: 'PIC 배차 편성 대기' },
  { en: 'Shuttle seat reserved', id: 'Kursi shuttle berhasil dipesan', ko: '셔틀 좌석이 예약되었습니다' },
  { en: 'Queued for PIC auto-draft', id: 'Masuk antrean auto-draft PIC', ko: 'PIC 자동 편성 대기열 등록됨' },
  { en: 'Shuttle order cancelled.', id: 'Pesanan shuttle dibatalkan.', ko: '셔틀 예약이 취소되었습니다.' },
  { en: 'Loading Shuttle Bus corridors and schedules...', id: 'Memuat koridor dan jadwal Shuttle Bus...', ko: '셔틀버스 노선 및 시간표 불러오는 중...' },
  { en: 'Ordered', id: 'Dipesan', ko: '예약됨' },
  { en: 'e.g. Shift overtime line B', id: 'cth. Lembur shift line B', ko: '예: B라인 잔업 근무' },
  { en: 'You have no Shuttle Bus seat reservation on this date yet.', id: 'Anda belum memiliki pesanan kursi Shuttle Bus pada tanggal ini.', ko: '이 날짜에 예약된 셔틀버스 좌석이 없습니다.' },
  { en: 'Awaiting Draft', id: 'Menunggu Draft', ko: '편성 대기 중' },
  { en: 'Show Bus Status', id: 'Lihat Status Bus', ko: '버스 상태 보기' },
  { en: 'PIC has not drafted or published bus runs for this wave yet.', id: 'PIC belum menyusun atau mempublikasikan jadwal bus untuk gelombang ini.', ko: 'PIC가 아직 이 시간대의 버스 배차를 편성하거나 게시하지 않았습니다.' },
  { en: 'Unable to load Shuttle Bus data.', id: 'Gagal memuat data Shuttle Bus.', ko: '셔틀버스 데이터를 불러올 수 없습니다.' },
  { en: 'Unable to check destination route.', id: 'Gagal mengecek rute tujuan.', ko: '목적지 노선을 확인할 수 없습니다.' },
  { en: 'Unable to save Shuttle Bus order.', id: 'Gagal menyimpan pesanan Shuttle Bus.', ko: '셔틀버스 예약을 저장할 수 없습니다.' },
  { en: 'Failed to cancel shuttle order.', id: 'Gagal membatalkan pesanan shuttle.', ko: '셔틀 예약 취소에 실패했습니다.' },
  { en: 'Failed to open schedule board PDF.', id: 'Gagal membuka PDF papan jadwal.', ko: '시간표 PDF를 열 수 없습니다.' },
  // Shuttle PIC Admin Console & Bus Driver Console
  { en: 'Auto-drafted optimal schedule', id: 'Jadwal optimal berhasil disusun otomatis', ko: '최적 배차 시간표 자동 생성 완료' },
  { en: 'bus runs', id: 'armada bus', ko: '대 운행' },
  { en: 'Manual schedule overrides saved cleanly.', id: 'Perubahan jadwal manual berhasil disimpan.', ko: '수동 배차 수정 사항이 저장되었습니다.' },
  { en: 'Schedule published!', id: 'Jadwal berhasil dipublikasikan!', ko: '운행 시간표가 게시되었습니다!' },
  { en: 'Notified', id: 'Notifikasi terkirim ke', ko: '알림 발송:' },
  { en: 'bus drivers', id: 'supir bus', ko: '명의 버스 기사' },
  { en: 'Poster PNG downloaded cleanly.', id: 'Poster PNG berhasil diunduh.', ko: '포스터 PNG 다운로드 완료.' },
  { en: 'Manifest CSV exported.', id: 'Manifest CSV berhasil diekspor.', ko: '승객 명단 CSV 내보내기 완료.' },
  { en: 'Bus Driver login created cleanly (isolated from Company Car drivers).', id: 'Akun Supir Bus berhasil dibuat (terpisah dari driver mobil operasional).', ko: '버스 기사 계정이 생성되었습니다 (사내 차량 기사와 분리됨).' },
  { en: 'Bus Driver account updated.', id: 'Akun Supir Bus berhasil diperbarui.', ko: '버스 기사 계정이 업데이트되었습니다.' },
  { en: 'Charter Bus added to registry.', id: 'Armada Bus Charter berhasil ditambahkan.', ko: '전세 버스가 등록되었습니다.' },
  { en: 'Approved main-road stop registered.', id: 'Titik jalan utama berhasil didaftarkan.', ko: '승인된 간선도로 정류장이 등록되었습니다.' },
  { en: 'Automated main-road route drafting, overtime consolidation, separate Bus Driver logins & live GPS', id: 'Penyusunan rute jalan utama otomatis, penggabungan lembur, login Supir Bus terpisah & GPS langsung', ko: '간선도로 노선 자동 편성, 잔업 통합 배차, 전용 버스 기사 로그인 및 실시간 GPS' },
  { en: 'Loading Shuttle Bus operations...', id: 'Memuat operasional Shuttle Bus...', ko: '셔틀버스 운영 정보 불러오는 중...' },
  { en: 'Add Wave', id: 'Tambah Gelombang', ko: '시간대 추가' },
  { en: 'Create Wave', id: 'Buat Gelombang', ko: '시간대 생성' },
  { en: 'Wave Title', id: 'Nama Gelombang', ko: '시간대 제목' },
  { en: 'Board PDF / Print', id: 'Cetak / PDF Papan', ko: '배차판 PDF / 인쇄' },
  { en: 'Manifest PDF', id: 'Manifest PDF', ko: '승객 명단 PDF' },
  { en: 'Manifest CSV', id: 'Manifest CSV', ko: '승객 명단 CSV' },
  { en: 'Drafted & Editable Bus Runs', id: 'Jadwal Armada Bus (Bisa Diedit)', ko: '편성 및 편집 가능한 버스 배차' },
  { en: 'Add Bus Run', id: 'Tambah Bus', ko: '버스 추가' },
  { en: 'Save Manual Changes', id: 'Simpan Perubahan Manual', ko: '수동 변경 저장' },
  { en: 'No drafted bus runs yet. Click Auto-Draft Schedule or add a custom run.', id: 'Belum ada jadwal bus tersusun. Klik Susun Jadwal Otomatis atau tambah bus manual.', ko: '편성된 버스 운행이 없습니다. 자동 배차 생성을 누르거나 수동으로 추가하세요.' },
  { en: 'Unassigned Driver', id: 'Supir Belum Ditugaskan', ko: '배정 기사 없음' },
  { en: 'Unassigned', id: 'Belum Ditugaskan', ko: '미배정' },
  { en: 'Shown on Map', id: 'Tampil di Peta', ko: '지도에 표시 중' },
  { en: 'Preview Map', id: 'Lihat di Peta', ko: '지도 미리보기' },
  { en: 'Live Shuttle Bus Fleet Telemetry', id: 'Telemetri GPS Langsung Armada Bus Shuttle', ko: '실시간 셔틀버스 GPS 현황' },
  { en: 'No active Shuttle Bus telemetry yet.', id: 'Belum ada sinyal GPS Bus Shuttle yang aktif.', ko: '활성 셔틀버스 GPS 신호가 없습니다.' },
  { en: 'Waiting for Bus Driver GPS...', id: 'Menunggu sinyal GPS Supir Bus...', ko: '버스 기사 GPS 신호 대기 중...' },
  { en: 'Show All Buses', id: 'Tampilkan Semua Bus', ko: '모든 버스 보기' },
  { en: 'Focus on Map', id: 'Fokus di Peta', ko: '지도에서 보기' },
  { en: 'Dedicated DRV accounts with driver_kind=SHUTTLE_BUS; stays signed in and sends background GPS for their assigned charter bus.', id: 'Akun DRV khusus bus (SHUTTLE_BUS); tetap login otomatis dan mengirim GPS latar belakang untuk bus yang ditugaskan.', ko: '버스 전용 기사 계정(SHUTTLE_BUS); 자동 로그인 유지 및 배정 버스의 백그라운드 GPS 전송.' },
  { en: 'Bus Driver Full Name (e.g. Pak Eko - Bus 36 XO)', id: 'Nama Lengkap Supir Bus (cth. Pak Eko - Bus 36 XO)', ko: '버스 기사 성명 (예: Pak Eko - Bus 36 XO)' },
  { en: 'Username (e.g. bus_l93)', id: 'Username (cth. bus_l93)', ko: '아이디 (예: bus_l93)' },
  { en: 'Phone Number', id: 'Nomor Telepon', ko: '전화번호' },
  { en: 'Link Shuttle Bus', id: 'Hubungkan Armada Bus', ko: '셔틀버스 연결' },
  { en: 'No Bus Driver logins created yet.', id: 'Belum ada akun login Supir Bus yang dibuat.', ko: '생성된 버스 기사 계정이 없습니다.' },
  { en: 'Disable', id: 'Nonaktifkan', ko: '비활성화' },
  { en: 'Enable', id: 'Aktifkan', ko: '활성화' },
  { en: 'Charter Bus Fleet Registry', id: 'Daftar Armada Bus Charter', ko: '전세 버스 차량 등록부' },
  { en: 'NO BUS Code (e.g. 42 XO)', id: 'Kode NO BUS (cth. 42 XO)', ko: '버스 번호 코드 (예: 42 XO)' },
  { en: 'Vendor Name', id: 'Nama PO / Vendor', ko: '운수사명' },
  { en: 'Plate (optional)', id: 'Nomor Polisi (opsional)', ko: '차량 번호판 (선택)' },
  { en: 'Default RUTE BUS Label (e.g. CIKARANG - TAMBUN)', id: 'Label Default RUTE BUS (cth. CIKARANG - TAMBUN)', ko: '기본 버스 노선명 (예: CIKARANG - TAMBUN)' },
  { en: 'Add Charter Bus', id: 'Tambah Bus Charter', ko: '전세 버스 추가' },
  { en: 'No Driver Linked', id: 'Belum Ada Supir', ko: '연결된 기사 없음' },
  { en: 'Disabled', id: 'Nonaktif', ko: '비활성' },

  // Shuttle Bus Operational Hardening, FM Batch Approval, PO, BAP, 3-Way Match Invoice & Load Factor
  { en: 'Order cut-off updated', id: 'Batas waktu pemesanan diperbarui', ko: '예약 마감 시간이 업데이트되었습니다' },
  { en: 'min before departure', id: 'menit sebelum berangkat', ko: '분 전(출발 기준)' },
  { en: 'Order cut-off disabled for this wave.', id: 'Batas waktu pemesanan dinonaktifkan untuk gelombang ini.', ko: '이 회차의 예약 마감이 해제되었습니다.' },
  { en: 'Schedule cloned to', id: 'Jadwal disalin ke', ko: '일정이 복제되었습니다:' },
  { en: 'workdays', id: 'hari kerja', ko: '근무일' },
  { en: 'Bus & route batch submitted for Fleet Manager approval!', id: 'Batch rute & bus diajukan untuk persetujuan Fleet Manager!', ko: '노선 및 버스 배치가 플릿 매니저 승인으로 제출되었습니다!' },
  { en: 'Buses', id: 'Bus', ko: '대' },
  { en: 'Batch approved by Fleet Manager & published to passengers and drivers!', id: 'Batch disetujui Fleet Manager & dipublikasikan ke penumpang serta supir!', ko: '플릿 매니저가 배치를 승인하고 승객과 기사에게 게시했습니다!' },
  { en: 'Batch routes & buses approved by Fleet Manager.', id: 'Batch rute & bus telah disetujui oleh Fleet Manager.', ko: '플릿 매니저가 노선 및 버스 배치를 승인했습니다.' },
  { en: 'Revision requested by Fleet Manager.', id: 'Fleet Manager meminta revisi batch jadwal.', ko: '플릿 매니저가 수정을 요청했습니다.' },
  { en: 'PO & Vendor', id: 'PO & Vendor Bus', ko: 'PO 및 운수사' },
  { en: 'BAP & Invoice', id: 'BAP & Invoice', ko: '운행확인 및 인보이스' },
  { en: 'Load Factor & SLA', id: 'Okupansi & SLA', ko: '탑승률 및 SLA' },
  { en: 'Pending Fleet Manager Batch Approvals', id: 'Menunggu Persetujuan Batch Fleet Manager', ko: '플릿 매니저 배치 승인 대기' },
  { en: 'Cut-Off', id: 'Batas Pesan', ko: '마감 시간' },
  { en: 'Off', id: 'Nonaktif', ko: '해제' },
  { en: 'Locked because active/completed runs exist', id: 'Terkunci karena sudah ada bus berjalan/selesai', ko: '운행 중이거나 완료된 버스가 있어 잠겨 있습니다' },
  { en: 'Submit Batch to FM', id: 'Ajukan Batch ke FM', ko: 'FM 승인 제출' },
  { en: 'Fleet Manager Batch Route & Bus Review', id: 'Review Batch Rute & Bus oleh Fleet Manager', ko: '플릿 매니저 노선 및 버스 배치 검토' },
  { en: 'Est. Cost', id: 'Est. Biaya', ko: '예상 비용' },
  { en: 'Reviewed by', id: 'Direview oleh', ko: '검토자' },
  { en: 'Submit batch so Fleet Manager knows required routes & buses', id: 'Ajukan batch agar Fleet Manager mengetahui rute & bus yang diperlukan', ko: '플릿 매니저가 필요한 노선과 버스를 확인하도록 배치를 제출하세요' },
  { en: 'FM Note', id: 'Catatan FM', ko: 'FM 메모' },
  { en: 'Fleet Manager note (optional)...', id: 'Catatan Fleet Manager (opsional)...', ko: '플릿 매니저 메모 (선택)...' },
  { en: 'Approve Batch', id: 'Setujui Batch', ko: '배치 승인' },
  { en: 'Approve & Publish', id: 'Setujui & Publikasikan', ko: '승인 및 게시' },
  { en: 'Request Revision', id: 'Minta Revisi', ko: '수정 요청' },
  { en: 'Active / completed runs are locked as GPS & billing proof and cannot be wiped by re-drafting.', id: 'Bus yang berjalan/selesai terkunci sebagai bukti GPS & tagihan sehingga tidak terhapus saat auto-draft ulang.', ko: '운행 중이거나 완료된 버스는 GPS 및 정산 증빙으로 잠겨 재편성 시 삭제되지 않습니다.' },
  { en: 'Adjacent Wave Conflict', id: 'Bentrok Jadwal Berdekatan', ko: '인접 시간대 버스 중복' },
  { en: 'Extra / Standby Charter Bus required (all regular fleet units allocated).', id: 'Bus Tambahan / Cadangan diperlukan (seluruh armada reguler sudah terpakai).', ko: '추가/대기 전세 버스가 필요합니다 (정규 차량 모두 배정됨).' },
  { en: 'Clone to Next Workday', id: 'Salin ke Hari Kerja Berikutnya', ko: '다음 근무일로 복제' },
  { en: 'Clone 5 Workdays', id: 'Salin 5 Hari Kerja', ko: '5 근무일 복제' },
  { en: 'Unsaved Changes', id: 'Perubahan Belum Disimpan', ko: '저장되지 않은 변경 사항' },
  { en: 'Discard', id: 'Batalkan Edit', ko: '변경 취소' },
  { en: 'Extra Bus', id: 'Bus Ekstra', ko: '추가 버스' },
  { en: 'Extra / Standby Bus', id: 'Bus Ekstra / Cadangan', ko: '추가 / 대기 버스' },
  { en: 'No-Show', id: 'Tidak Hadir', ko: '미탑승' },
  { en: 'Substitute bus plate (optional, e.g. B 9988 CAD)', id: 'Plat nomor bus pengganti (opsional, cth. B 9988 CAD)', ko: '대체 버스 번호판 (선택, 예: B 9988 CAD)' },
  { en: 'Substitute bus plate saved.', id: 'Plat nomor bus pengganti disimpan.', ko: '대체 버스 번호판이 저장되었습니다.' },
  { en: 'Save Plate', id: 'Simpan Plat', ko: '번호판 저장' },
  { en: 'Charter Bus Fleet Registry & Compliance', id: 'Daftar Armada Bus Charter & Kepatuhan Dokumen', ko: '전세 버스 차량 등록부 및 서류 관리' },
  { en: 'Document Compliance Alerts (STNK / KIR / SIM)', id: 'Peringatan Masa Berlaku Dokumen (STNK / KIR / SIM)', ko: '서류 만료 알림 (STNK / KIR / 면허증)' },
  { en: 'EXPIRED', id: 'KADALUARSA', ko: '만료됨' },
  { en: 'Select PO Bus Vendor', id: 'Pilih Vendor PO Bus', ko: '운수사 선택' },
  { en: 'Sub', id: 'Pengganti', ko: '대체' },
  { en: 'Sub Plate', id: 'Plat Pengganti', ko: '대체 번호판' },
  { en: 'Bus compliance & substitute plate saved.', id: 'Data dokumen & plat pengganti bus disimpan.', ko: '버스 서류 및 대체 번호판이 저장되었습니다.' },
  { en: 'Save Docs', id: 'Simpan Dok', ko: '서류 저장' },
  { en: 'Failed to open printable document.', id: 'Gagal membuka dokumen cetak.', ko: '인쇄 문서를 열지 못했습니다.' },
  { en: 'Invoice CSV exported for Finance.', id: 'CSV Invoice berhasil diekspor untuk Finance.', ko: '재무팀용 인보이스 CSV가 내보내졌습니다.' },
  { en: 'Failed to export Invoice CSV.', id: 'Gagal mengekspor CSV Invoice.', ko: '인보이스 CSV 내보내기에 실패했습니다.' },
  { en: 'PO Bus vendor added.', id: 'Vendor PO Bus berhasil ditambahkan.', ko: '운수사가 추가되었습니다.' },
  { en: 'Failed to save vendor.', id: 'Gagal menyimpan data vendor.', ko: '운수사 저장에 실패했습니다.' },
  { en: 'Rate card added.', id: 'Kontrak tarif berhasil ditambahkan.', ko: '요금표가 추가되었습니다.' },
  { en: 'Failed to save rate card.', id: 'Gagal menyimpan kontrak tarif.', ko: '요금표 저장에 실패했습니다.' },
  { en: 'Bus Purchase Order issued cleanly.', id: 'Purchase Order (PO) Bus berhasil diterbitkan.', ko: '버스 발주서(PO)가 발행되었습니다.' },
  { en: 'Failed to create Purchase Order.', id: 'Gagal menerbitkan Purchase Order.', ko: '발주서 생성에 실패했습니다.' },
  { en: 'Failed to update run billing status.', id: 'Gagal memperbarui status tagihan ritase.', ko: '운행 정산 상태 업데이트에 실패했습니다.' },
  { en: 'Invoice recorded & 3-Way Matched', id: 'Invoice dicatat & 3-Way Match selesai', ko: '인보이스 등록 및 3자 대사 완료' },
  { en: 'Failed to record vendor invoice.', id: 'Gagal mencatat invoice vendor.', ko: '운수사 인보이스 등록에 실패했습니다.' },
  { en: 'Invoice marked as PAID.', id: 'Invoice ditandai sudah DIBAYAR (PAID).', ko: '인보이스가 결제 완료(PAID)로 표시되었습니다.' },
  { en: 'Failed to update invoice payment.', id: 'Gagal memperbarui status pembayaran invoice.', ko: '인보이스 결제 상태 업데이트에 실패했습니다.' },
  { en: 'Billing Period', id: 'Periode Tagihan', ko: '정산 기간' },
  { en: 'All PO Bus Vendors', id: 'Semua Vendor PO Bus', ko: '전체 운수사' },
  { en: 'Loading Shuttle Bus billing data...', id: 'Memuat data PO, BAP & Invoice Bus...', ko: '셔틀버스 정산 데이터를 불러오는 중...' },
  { en: 'Bus Purchase Orders (PO) & Live Burn-Rate', id: 'Purchase Order (PO) Bus & Monitoring Kuota', ko: '버스 발주서(PO) 및 실시간 소진율' },
  { en: 'Auto-generates monthly/per-trip PO from active vendor buses & rate cards with live quota burn-rate alerts (80% / 100%).', id: 'Otomatis membuat PO bulanan/per ritase dari armada & kontrak tarif vendor dengan pantauan kuota (80% / 100%).', ko: '활성 버스와 요금표를 기반으로 월정액/회당 PO를 자동 생성하고 소진율(80%/100%)을 모니터링합니다.' },
  { en: 'Hybrid (Per Trip + Monthly)', id: 'Kombinasi (Per Ritase + Bulanan)', ko: '혼합형 (회당 + 월정액)' },
  { en: 'Per Trip (Ritase)', id: 'Per Ritase (Per Trip)', ko: '회당 정산 (Per Trip)' },
  { en: 'Monthly Fixed Charter', id: 'Paket Bulanan Tetap', ko: '월정액 계약' },
  { en: 'PPN 11% (Effective PMK 131)', id: 'PPN 11% (Efektif PMK 131/2024)', ko: '부가세 11% (PMK 131 실효세율)' },
  { en: 'Exempt PPN 0% (Public Transport)', id: 'Bebas PPN 0% (Angkutan Umum)', ko: '부가세 면제 0% (대중교통)' },
  { en: 'PPN 12% (UU HPP)', id: 'PPN 12% (UU HPP)', ko: '부가세 12% (UU HPP)' },
  { en: 'Working Days', id: 'Hari Kerja', ko: '근무일 수' },
  { en: 'Est. OT Trips / Bus', id: 'Est. Ritase OT / Bus', ko: '버스당 예상 OT 회수' },
  { en: 'Issue Bus PO', id: 'Terbitkan PO Bus', ko: '버스 PO 발행' },
  { en: 'No Bus Purchase Orders issued for this month yet.', id: 'Belum ada Purchase Order Bus untuk bulan ini.', ko: '이번 달에 발행된 버스 PO가 없습니다.' },
  { en: 'Quota', id: 'Kuota', ko: '할당량' },
  { en: 'Print PO PDF', id: 'Cetak PO PDF', ko: 'PO PDF 인쇄' },
  { en: 'Realized', id: 'Realisasi', ko: '실적' },
  { en: 'PO Ceiling (DPP)', id: 'Plafon PO (DPP)', ko: 'PO 한도 (공급가액)' },
  { en: 'Est. Net', id: 'Est. Netto', ko: '예상 실지급액' },
  { en: 'PO Bus Vendors & Contracts', id: 'Master Vendor PO Bus & Kontrak', ko: '운수사 마스터 및 계약 관리' },
  { en: 'PO Bus Name (e.g. Sinar Jaya)', id: 'Nama PO Bus (cth. Sinar Jaya)', ko: '운수사명 (예: Sinar Jaya)' },
  { en: 'NPWP (optional)', id: 'NPWP (opsional)', ko: '사업자등록번호 NPWP (선택)' },
  { en: 'Vendor PIC & Phone', id: 'PIC & No. HP Vendor', ko: '운수사 담당자 및 연락처' },
  { en: 'Contract End Date', id: 'Tanggal Akhir Kontrak', ko: '계약 종료일' },
  { en: 'Add PO Bus Vendor', id: 'Tambah Vendor PO Bus', ko: '운수사 추가' },
  { en: 'Contract Expired', id: 'Kontrak Habis', ko: '계약 만료' },
  { en: 'Exp.', id: 'Habis', ko: '만료' },
  { en: 'Non-NPWP (PPh 23 4%)', id: 'Non-NPWP (PPh 23 4%)', ko: 'NPWP 미등록 (원천세 4%)' },
  { en: 'Contract', id: 'Kontrak', ko: '계약' },
  { en: 'SLA Penalty', id: 'Penalti SLA', ko: 'SLA 위약금' },
  { en: 'Contract Rate Cards (Per Trip & Monthly)', id: 'Kontrak Tarif (Per Ritase & Bulanan)', ko: '계약 요금표 (회당 및 월정액)' },
  { en: 'All Corridors (Default)', id: 'Semua Koridor (Default)', ko: '전체 노선 (기본)' },
  { en: 'Base Rate IDR', id: 'Tarif Dasar (Rp)', ko: '기본 요금 (IDR)' },
  { en: 'OT 19:00 +IDR', id: 'Tambahan OT 19:00 (Rp)', ko: 'OT 19:00 추가금' },
  { en: 'Shift 2 +IDR', id: 'Tambahan Shift 2 (Rp)', ko: '2교대 추가금' },
  { en: 'Add Rate Card', id: 'Tambah Kontrak Tarif', ko: '요금표 추가' },
  { en: 'All Corridors', id: 'Semua Koridor', ko: '전체 노선' },
  { en: 'BAP Trip Proof & GPS Reconciliation', id: 'Berita Acara Ritase (BAP) & Bukti GPS', ko: '운행 확인서(BAP) 및 GPS 대사' },
  { en: 'Auto-verifies completed bus runs against GPS telemetry & SLA arrival times before invoicing.', id: 'Memverifikasi otomatis ritase bus selesai dengan bukti GPS & ketepatan waktu SLA sebelum penagihan.', ko: '인보이스 정산 전 완료된 운행을 GPS 기록 및 SLA 도착 시간과 자동 검증합니다.' },
  { en: 'Print BAP PDF', id: 'Cetak BAP PDF', ko: 'BAP PDF 인쇄' },
  { en: 'Billable Runs', id: 'Ritase Ditagihkan', ko: '정산 대상 운행' },
  { en: 'SLA Late / No GPS', id: 'Telat SLA / Tanpa GPS', ko: 'SLA 지연 / GPS 없음' },
  { en: 'Verified BAP DPP', id: 'Total DPP BAP Valid', ko: '검증된 BAP 공급가액' },
  { en: 'No published shuttle runs found for this billing period.', id: 'Belum ada ritase bus terpublikasi pada periode tagihan ini.', ko: '이 정산 기간에 게시된 셔틀 운행이 없습니다.' },
  { en: 'Date / Wave', id: 'Tanggal / Jam', ko: '날짜 / 회차' },
  { en: 'Evidence Flag', id: 'Status Bukti', ko: '증빙 상태' },
  { en: 'Net Amount', id: 'Nilai Netto', ko: '순금액' },
  { en: 'Exclude', id: 'Coret', ko: '제외' },
  { en: 'Mark Billable', id: 'Jadikan Valid', ko: '정산 포함' },
  { en: 'Vendor Invoices & 3-Way Matching (PO <-> BAP <-> Invoice)', id: 'Invoice Vendor & 3-Way Matching (PO <-> BAP <-> Invoice)', ko: '운수사 인보이스 및 3자 대사 (PO <-> BAP <-> 인보이스)' },
  { en: 'Auto-calculates Indonesian PPN (0% / 11% PMK 131 / 12%) & PPh 23 (2% NPWP / 4% Non-NPWP) and flags billing discrepancies.', id: 'Menghitung otomatis PPN (0% / 11% PMK 131 / 12%) & PPh 23 (2% NPWP / 4% Non-NPWP) serta mendeteksi selisih tagihan.', ko: '인도네시아 부가세(0%/11%/12%) 및 PPh 23(2%/4%)을 자동 계산하고 청구 차이를 감지합니다.' },
  { en: 'Export Finance CSV', id: 'Ekspor CSV Finance', ko: '재무 CSV 내보내기' },
  { en: 'Vendor', id: 'Vendor', ko: '운수사' },
  { en: 'Auto-link PO', id: 'Hubungkan PO Otomatis', ko: 'PO 자동 연결' },
  { en: 'Vendor Invoice No.', id: 'Nomor Invoice Vendor', ko: '운수사 인보이스 번호' },
  { en: 'Faktur Pajak No.', id: 'Nomor Faktur Pajak', ko: '세금계산서 번호' },
  { en: 'Claimed Trips (blank = BAP)', id: 'Klaim Ritase (kosong = BAP)', ko: '청구 회수 (공란 = BAP)' },
  { en: 'Claimed Amount IDR (blank = BAP)', id: 'Klaim Tagihan Rp (kosong = BAP)', ko: '청구 금액 IDR (공란 = BAP)' },
  { en: 'Due Date', id: 'Tanggal Jatuh Tempo', ko: '결제 기한' },
  { en: 'Verify & Record Invoice', id: 'Verifikasi & Catat Invoice', ko: '인보이스 검증 및 등록' },
  { en: 'No vendor invoices recorded for this period yet.', id: 'Belum ada invoice vendor yang dicatat pada periode ini.', ko: '이 기간에 등록된 운수사 인보이스가 없습니다.' },
  { en: 'Due', id: 'Jatuh Tempo', ko: '마감일' },
  { en: 'OVERDUE', id: 'LEWAT JATUH TEMPO', ko: '연체' },
  { en: 'Verification PDF', id: 'PDF Verifikasi', ko: '검증서 PDF' },
  { en: '3-Way Match', id: 'Rekonsiliasi 3-Way', ko: '3자 대사' },
  { en: 'Claimed', id: 'Klaim Vendor', ko: '청구' },
  { en: 'System BAP', id: 'BAP Sistem', ko: '시스템 BAP' },
  { en: 'Discrepancy', id: 'Selisih', ko: '차이' },
  { en: 'Net Payable', id: 'Netto Dibayar', ko: '실지급액' },
  { en: 'Payment / Transfer Ref', id: 'No. Referensi Transfer', ko: '이체 참조번호' },
  { en: 'Mark Paid', id: 'Tandai Lunas', ko: '결제 완료 처리' },
  { en: 'Avg Load Factor', id: 'Rata-rata Okupansi', ko: '평균 탑승률' },
  { en: 'Waitlisted Pax', id: 'Penumpang Antrean', ko: '대기 승객' },
  { en: 'AI Route Merging & Efficiency Insight', id: 'Wawasan AI Penggabungan Rute & Efisiensi', ko: 'AI 노선 통합 및 효율성 인사이트' },
  { en: 'AI Smart Optimizer', id: 'AI Smart Optimizer', ko: 'AI 스마트 최적화' },
  { en: 'Gemini AI Enhanced', id: 'Didukung Gemini AI', ko: 'Gemini AI 고도화' },
  { en: 'Merge Accepted', id: 'Penggabungan Diterima', ko: '노선 통합 수락됨' },
  { en: 'Kept Separate (No Merge)', id: 'Tetap Terpisah (Tanpa Gabung)', ko: '개별 운행 유지 (통합 안 함)' },
  { en: 'Refresh AI', id: 'Muat Ulang AI', ko: 'AI 새로고침' },
  { en: 'Buses Saved', id: 'Bus Dihemat', ko: '절감 버스 수' },
  { en: 'Load Factor Efficiency', id: 'Efisiensi Okupansi', ko: '탑승률 효율' },
  { en: 'Est. Wave Savings', id: 'Est. Penghematan Gelombang', ko: '예상 배차 절감액' },
  { en: 'PIC Decision', id: 'Keputusan PIC', ko: 'PIC 결정' },
  { en: 'Score', id: 'Skor', ko: '점수' },
  { en: 'Accept Merge', id: 'Terima Penggabungan', ko: '통합 수락' },
  { en: 'Keep Separate (No Merge)', id: 'Tetap Terpisah (Tanpa Gabung)', ko: '개별 운행 유지' },
  { en: 'AI route merge applied cleanly.', id: 'Penggabungan rute AI berhasil diterapkan.', ko: 'AI 노선 통합이 적용되었습니다.' },
  { en: 'Schedule kept separate without route merging.', id: 'Jadwal dipertahankan terpisah tanpa penggabungan rute.', ko: '노선 통합 없이 개별 운행으로 유지되었습니다.' },
  { en: 'Failed to apply AI route merge decision.', id: 'Gagal menerapkan keputusan penggabungan rute AI.', ko: 'AI 노선 통합 결정을 적용하지 못했습니다.' },
  { en: 'Bus Code', id: 'Kode Bus', ko: '버스 코드' },
  { en: 'Assign Driver by Bus', id: 'Atur Supir Berdasarkan Bus', ko: '버스별 기사 배정' },
  { en: 'Flexible Pool (No Fixed Driver)', id: 'Pool Fleksibel (Tanpa Supir Tetap)', ko: '유연 풀 (고정 기사 없음)' },
  { en: 'Move Stop Earlier', id: 'Geser Titik Lebih Awal', ko: '정류장 순서 앞으로' },
  { en: 'Move Stop Later', id: 'Geser Titik Lebih Akhir', ko: '정류장 순서 뒤로' },
  { en: 'Booked Passengers', id: 'Penumpang Terdaftar', ko: '예약 승객' },
  { en: 'Arrange', id: 'Atur', ko: '배치' },
  { en: 'Hide', id: 'Tutup', ko: '숨기기' },
  { en: 'No passengers assigned to this bus yet.', id: 'Belum ada penumpang di bus ini.', ko: '이 버스에 배정된 승객이 없습니다.' },
  { en: 'Move to Bus', id: 'Pindah ke Bus', ko: '버스로 이동' },
  { en: 'Fixed Route Boarding QR Posters (For Bus Drivers)', id: 'Poster QR Boarding Tetap per Rute (Untuk Supir Bus)', ko: '노선별 고정 탑승 QR 포스터 (버스 기사님용)' },
  { en: 'Each route has a permanent QR code. Print and display on the bus so passengers scan it when boarding.', id: 'Setiap rute memiliki kode QR tetap. Cetak dan tempel di bus agar penumpang dapat memindainya saat naik.', ko: '각 노선에는 영구 고정 QR 코드가 부여됩니다. 출력하여 버스에 부착하면 승객이 탑승 시 스캔합니다.' },
  { en: 'Fixed Route Boarding QR', id: 'QR Boarding Tetap Rute', ko: '노선 고정 탑승 QR' },
  { en: 'Print Route QR', id: 'Cetak QR Rute', ko: '노선 QR 인쇄' },
  { en: 'Pick-Up Point', id: 'Titik Jemput', ko: '승차 지점' },
  { en: 'Drop-Off Point', id: 'Titik Turun', ko: '하차 지점' },
  { en: 'Search below', id: 'Cari di bawah', ko: '아래에서 검색' },
  { en: 'Search FM/Admin approved point (e.g. BTC, Exit Tol Bekasi Timur, Living Plaza Jababeka)...', id: 'Cari titik resmi FM/Admin (mis. BTC, Exit Tol Bekasi Timur, Living Plaza Jababeka)...', ko: 'FM/관리자 승인 지점 검색 (예: BTC, 동부 브카시 톨 출구, 리빙 플라자 자바베카)...' },
  { en: 'No approved point matches your search. Only locations set by Fleet Manager / Admin can be selected.', id: 'Tidak ada titik resmi yang cocok. Hanya lokasi yang diatur Fleet Manager / Admin yang dapat dipilih.', ko: '검색어와 일치하는 승인된 지점이 없습니다. 플릿 매니저/관리자가 설정한 지점만 선택할 수 있습니다.' },
  { en: 'Pick any individual point set by FM/Admin. Nearby points are automatically grouped by AI for efficient bus routes.', id: 'Pilih titik individual yang diatur FM/Admin. Titik berdekatan akan digabungkan otomatis oleh AI untuk efisiensi rute bus.', ko: 'FM/관리자가 설정한 개별 지점을 선택하세요. 가까운 지점은 AI가 효율적인 버스 노선으로 자동 통합합니다.' },
  { en: 'Find Exact Point', id: 'Cari Titik Akurat', ko: '정확한 지점 찾기' },
  { en: 'Find Point', id: 'Cari Titik', ko: '지점 찾기' },
  { en: 'Pin Exact Point on Map', id: 'Tandai Titik di Peta', ko: '지도에서 정확한 지점 선택' },
  { en: 'Hide Map Picker', id: 'Tutup Peta', ko: '지도 닫기' },
  { en: 'Hide Map', id: 'Tutup Peta', ko: '지도 숨기기' },
  { en: 'Edit / Repin', id: 'Edit / Ubah Titik', ko: '편집 / 위치 변경' },
  { en: 'Use Pinned Road Name', id: 'Gunakan Nama Jalan Pin', ko: '핀 도로명 적용' },
  { en: 'Verify on Google Maps', id: 'Cek di Google Maps', ko: 'Google 지도에서 확인' },
  { en: 'Verify on Map', id: 'Cek di Peta', ko: '지도에서 확인' },
  { en: 'Pinned Coordinates', id: 'Koordinat Terpin', ko: '고정된 좌표' },
  { en: 'Exact coordinates applied', id: 'Koordinat akurat diterapkan', ko: '정확한 좌표가 적용되었습니다' },
  { en: 'Drag or tap map (switch to Satellite for exact shelter/gate)', id: 'Geser atau ketuk peta (gunakan Satelit untuk titik halte/gerbang akurat)', ko: '지도를 드래그하거나 탭하세요 (정확한 정류장/게이트는 위성 보기 권장)' },
  { en: 'Drag or tap map to adjust exact point', id: 'Geser atau ketuk peta untuk sesuaikan titik akurat', ko: '정확한 지점을 맞추려면 지도를 드래그하거나 탭하세요' },
  { en: 'Remove approved stop', id: 'Hapus titik resmi', ko: '승인된 정류장 삭제' },
  { en: 'Approved stop removed.', id: 'Titik resmi berhasil dihapus.', ko: '승인된 정류장이 삭제되었습니다.' },
  { en: 'Department Admin', id: 'Admin Departemen', ko: '부서 관리자' },
  { en: 'Regular Employee', id: 'Karyawan Reguler', ko: '일반 직원' },
  { en: 'Shuttle Bus Only', id: 'Khusus Bus Antar-Jemput', ko: '셔틀버스 전용' },
  { en: 'Company Car + Shuttle', id: 'Mobil Operasional + Shuttle', ko: '법인차 + 셔틀버스' },
  { en: 'Dept Admin', id: 'Admin Dept', ko: '부서 관리자' },
  { en: 'Shuttle Only', id: 'Shuttle Saja', ko: '셔틀 전용' },
  { en: 'Point Name', id: 'Nama Titik', ko: '지점 이름' },
  { en: 'Road Name', id: 'Nama Jalan', ko: '도로명' },
  { en: 'Save Point', id: 'Simpan Titik', ko: '지점 저장' },
  { en: 'Individual pick-up/drop-off point updated.', id: 'Titik jemput/turun individual diperbarui.', ko: '개별 승하차 지점이 업데이트되었습니다.' },
  { en: 'Failed to update stop point.', id: 'Gagal memperbarui titik henti.', ko: '정류장 지점 업데이트에 실패했습니다.' },
  { en: 'Book up to 5 days ahead (closes 14:30 WIB day before). Free cancel up to 1 hour before departure.', id: 'Pesan hingga 5 hari ke depan (tutup 14:30 WIB H-1). Batal gratis hingga 1 jam sebelum berangkat.', ko: '최대 5일 전까지 예약 가능 (전날 14:30 WIB 마감). 출발 1시간 전까지 무료 취소 가능.' },
  { en: '1. Choose Travel Date (Up to 5 Days Ahead)', id: '1. Pilih Tanggal Perjalanan (Maks. 5 Hari ke Depan)', ko: '1. 이동 날짜 선택 (최대 5일 전까지)' },
  { en: '2. Select Departure Wave', id: '2. Pilih Gelombang Keberangkatan', ko: '2. 출발 시간대 선택' },
  { en: 'Sun', id: 'Min', ko: '일' },
  { en: 'Mon', id: 'Sen', ko: '월' },
  { en: 'Tue', id: 'Sel', ko: '화' },
  { en: 'Wed', id: 'Rab', ko: '수' },
  { en: 'Thu', id: 'Kam', ko: '목' },
  { en: 'Fri', id: 'Jum', ko: '금' },
  { en: 'Sat', id: 'Sab', ko: '토' },
  { en: 'Closed', id: 'Tutup', ko: '마감' },
  { en: 'Closes', id: 'Tutup', ko: '마감' },
  { en: 'EXTRA TIME', id: 'WAKTU TAMBAHAN', ko: '연장 시간' },
  { en: 'Extra Time', id: 'Waktu Tambahan', ko: '연장 시간' },
  { en: 'Clear', id: 'Hapus', ko: '해제' },
  { en: 'OT schedule active', id: 'Jadwal OT aktif', ko: '잔업 노선 활성화됨' },
  { en: 'Waiting OT or >7 Pax/stop', id: 'Menunggu OT atau >7 Org/titik', ko: '잔업 또는 정류장당 7명 초과 대기' },
  { en: 'Booking closed for', id: 'Pemesanan ditutup untuk', ko: '예약이 마감되었습니다:' },
  { en: 'closes 14:30 WIB day before', id: 'tutup 14:30 WIB hari sebelumnya', ko: '전날 14:30 WIB 마감' },
  { en: 'Emergency Production Manpower?', id: 'Kebutuhan Darurat Produksi?', ko: '긴급 생산 인력 필요?' },
  { en: 'Request late seat approval from Admin / Fleet Manager.', id: 'Ajukan persetujuan kursi darurat ke Admin / Fleet Manager.', ko: '관리자/플릿 매니저에게 긴급 좌석 승인을 요청하세요.' },
  { en: 'Request Emergency Seat', id: 'Ajukan Kursi Darurat', ko: '긴급 좌석 요청' },
  { en: 'Reason (e.g. Urgent Line B Production OT)', id: 'Alasan (mis. Lembur Darurat Produksi Line B)', ko: '사유 (예: 라인 B 긴급 생산 잔업)' },
  { en: 'Submit Emergency Approval Request', id: 'Kirim Permintaan Persetujuan Darurat', ko: '긴급 승인 요청 제출' },
  { en: 'Please select a wave and enter a brief emergency production reason.', id: 'Pilih gelombang dan masukkan alasan darurat produksi secara singkat.', ko: '출발 시간대를 선택하고 긴급 생산 사유를 간단히 입력하세요.' },
  { en: 'Emergency late-booking request sent to Admin / Fleet Manager for approval.', id: 'Permintaan kursi darurat dikirim ke Admin / Fleet Manager untuk persetujuan.', ko: '긴급 좌석 요청이 관리자/플릿 매니저에게 전송되었습니다.' },
  { en: 'Failed to submit emergency late-booking request.', id: 'Gagal mengirim permintaan kursi darurat.', ko: '긴급 좌석 요청 전송에 실패했습니다.' },
  { en: 'SEIN-P Factory', id: 'Pabrik SEIN-P', ko: 'SEIN-P 공장' },
  { en: 'Choose Drop-Off Stop', id: 'Pilih Titik Turun', ko: '하차 정류장 선택' },
  { en: 'Choose Pick-Up Stop', id: 'Pilih Titik Jemput', ko: '승차 정류장 선택' },
  { en: 'My Usual Stop', id: 'Titik Biasa Saya', ko: '자주 이용하는 정류장' },
  { en: 'Search stop, mall, or area (e.g. Cikarang, Summarecon, Blok M)...', id: 'Cari titik, mal, atau area (mis. Cikarang, Summarecon, Blok M)...', ko: '정류장, 쇼핑몰, 지역 검색 (예: 치카랑, 수마레콘, 블록M)...' },
  { en: 'You can pick a different stop for any day (e.g. mall, hangout, or shopping area along approved bus routes).', id: 'Anda bebas memilih titik berbeda di hari mana pun (mis. mal, tempat nongkrong, atau area belanja di jalur bus resmi).', ko: '어느 날이든 다른 정류장(예: 승인된 버스 노선 내 쇼핑몰/모임 장소)을 자유롭게 선택할 수 있습니다.' },
  { en: 'Optional note (e.g. Line B OT)', id: 'Catatan opsional (mis. OT Line B)', ko: '선택 메모 (예: 라인 B 잔업)' },
  { en: 'Up to 5 Days', id: 'Hingga 5 Hari', ko: '최대 5일' },
  { en: 'Free cancel up to 1h before departure', id: 'Batal gratis hingga 1 jam sebelum berangkat', ko: '출발 1시간 전까지 무료 취소' },
  { en: 'Confirm Multi-Day Seat Order', id: 'Konfirmasi Pesan Kursi Multi-Hari', ko: '다일 좌석 예약 확인' },
  { en: 'My Emergency Late-Booking Requests', id: 'Permintaan Kursi Darurat Saya', ko: '내 긴급 좌석 요청' },
  { en: 'Pending Emergency Production Late-Booking Requests', id: 'Permintaan Kursi Darurat Produksi Menunggu Persetujuan', ko: '승인 대기 중인 긴급 생산 좌석 요청' },
  { en: 'Approve Seat', id: 'Setujui Kursi', ko: '좌석 승인' },
  { en: 'Extra booking time cleared.', id: 'Waktu tambahan pemesanan dihapus.', ko: '예약 연장 시간이 해제되었습니다.' },
  { en: 'Extra booking time granted', id: 'Waktu tambahan pemesanan diberikan', ko: '예약 연장 시간이 부여되었습니다' },
  { en: 'Failed to extend booking time.', id: 'Gagal memperpanjang waktu pemesanan.', ko: '예약 시간 연장에 실패했습니다.' },
  { en: 'Emergency shuttle seat approved & booked.', id: 'Kursi bus darurat disetujui & dipesan.', ko: '긴급 셔틀 좌석이 승인 및 예약되었습니다.' },
  { en: 'Emergency shuttle request declined.', id: 'Permintaan bus darurat ditolak.', ko: '긴급 셔틀 요청이 거절되었습니다.' },
  { en: 'Failed to process emergency booking request.', id: 'Gagal memproses permintaan pemesanan darurat.', ko: '긴급 예약 요청 처리에 실패했습니다.' },
  { en: 'Booking Deadline', id: 'Batas Waktu Pesan', ko: '예약 마감 시간' },
  { en: 'Booking deadline updated', id: 'Batas waktu pesan diperbarui', ko: '예약 마감 시간이 업데이트되었습니다' },
  { en: 'Switch to Next Open Date', id: 'Pindah ke Tanggal Buka Berikutnya', ko: '다음 예약 가능 날짜로 이동' },
  { en: 'Default', id: 'Bawaan', ko: '기본값' },
  { en: 'PICKUP', id: 'JEMPUT', ko: '승차' },
  { en: 'DROP-OFF', id: 'TURUN', ko: '하차' },
  { en: 'PASS-THROUGH (0 Pax)', id: 'LEWAT SAJA (0 Org)', ko: '무정차 통과 (0명)' },
  { en: 'Approaching Stop', id: 'Mendekati Titik', ko: '정류장 접근 중' },
  { en: 'Multi-Stop Route Sequence', id: 'Urutan Multi-Titik Rute', ko: '다중 정류장 노선 순서' },
  { en: 'Pickup Route to Hub', id: 'Rute Jemput ke Pabrik', ko: '공장행 승차 노선' },
  { en: 'Drop-Off Route from Hub', id: 'Rute Antar dari Pabrik', ko: '공장 출발 하차 노선' },
  { en: 'Active Stops Reached', id: 'Titik Aktif Dilewati', ko: '활성 정류장 도착' },
  { en: 'Pass-Through', id: 'Lewat Saja', ko: '통과' },
  { en: 'Active Stops Only', id: 'Titik Aktif Saja', ko: '활성 정류장만' },
  { en: 'All Route Stops', id: 'Semua Titik Rute', ko: '전체 노선 정류장' },
  { en: 'Navigate All Stops (Google Maps)', id: 'Navigasi Semua Titik (Google Maps)', ko: '전체 정류장 내비게이션 (Google Maps)' },
  { en: 'Pax to Drop Off', id: 'Org Turun', ko: '명 하차 예정' },
  { en: 'NEXT', id: 'BERIKUTNYA', ko: '다음' },
  { en: 'Nav', id: 'Arah', ko: '길안내' },
  { en: 'Tap to expand QR', id: 'Ketuk untuk memperbesar QR', ko: 'QR 확대하려면 탭' },
  { en: 'Live camera unavailable on this browser. Tap "Scan via Camera Photo" or type the QR code below.', id: 'Kamera langsung tidak tersedia di peramban ini. Ketuk "Pindai via Foto Kamera" atau ketik kode QR di bawah.', ko: '이 브라우저에서는 실시간 카메라를 사용할 수 없습니다. "카메라 사진으로 스캔"을 누르거나 아래에 QR 코드를 입력하세요.' },
  { en: 'Camera permission was blocked. Allow Camera access or tap "Scan via Camera Photo" below to scan immediately.', id: 'Izin kamera diblokir. Izinkan akses Kamera atau ketuk "Pindai via Foto Kamera" di bawah untuk langsung memindai.', ko: '카메라 권한이 차단되었습니다. 카메라 접근을 허용하거나 아래 "카메라 사진으로 스캔"을 눌러 바로 스캔하세요.' },
  { en: 'Unable to start live camera. Tap "Scan via Camera Photo" below or enter the QR code manually.', id: 'Tidak dapat memulai kamera langsung. Ketuk "Pindai via Foto Kamera" di bawah atau masukkan kode QR secara manual.', ko: '실시간 카메라를 시작할 수 없습니다. 아래 "카메라 사진으로 스캔"을 누르거나 QR 코드를 직접 입력하세요.' },
  { en: 'No QR code detected in the photo. Move closer to the QR code and try again.', id: 'Kode QR tidak terdeteksi pada foto. Dekatkan ke kode QR lalu coba lagi.', ko: '사진에서 QR 코드를 찾지 못했습니다. QR 코드에 더 가까이 다가가 다시 시도하세요.' },
  { en: 'Could not read QR photo. Please try again or type the QR code manually.', id: 'Foto QR tidak dapat dibaca. Coba lagi atau ketik kode QR secara manual.', ko: 'QR 사진을 읽을 수 없습니다. 다시 시도하거나 QR 코드를 직접 입력하세요.' },
  { en: 'Use Camera Photo Scan or Retry Camera below', id: 'Gunakan Pindai Foto Kamera atau Coba Kamera Lagi di bawah', ko: '아래 카메라 사진 스캔 또는 카메라 재시도를 사용하세요' },
  { en: 'Starting camera QR scanner...', id: 'Memulai pemindai QR kamera...', ko: '카메라 QR 스캐너 시작 중...' },
  { en: 'Reading QR Photo...', id: 'Membaca Foto QR...', ko: 'QR 사진 읽는 중...' },
  { en: 'Scan via Camera Photo', id: 'Pindai via Foto Kamera', ko: '카메라 사진으로 스캔' },
  { en: 'Retry Camera', id: 'Coba Kamera Lagi', ko: '카메라 재시도' },
  { en: 'Camera Settings', id: 'Pengaturan Kamera', ko: '카메라 설정' },
  { en: 'GF-SHT ticket code', id: 'Kode tiket GF-SHT', ko: 'GF-SHT 티켓 코드' },
  { en: 'Or type Route QR (e.g. GF-ROUTE:CAKUNG)', id: 'Atau ketik Kode QR Rute (mis. GF-ROUTE:CAKUNG)', ko: '또는 노선 QR 코드 입력 (예: GF-ROUTE:CAKUNG)' },
  { en: 'Fixed Route Boarding QR (Show or Print for Passengers)', id: 'QR Boarding Tetap Rute (Tampilkan atau Cetak untuk Penumpang)', ko: '노선 고정 탑승 QR (승객에게 표시 또는 인쇄)' },
  { en: 'Tap the QR to expand fullscreen or print it once to display on the bus door.', id: 'Ketuk QR untuk memperbesar layar penuh atau cetak sekali untuk ditempel di pintu bus.', ko: 'QR을 탭하여 전체 화면으로 확대하거나 한 번 출력하여 버스 출입문에 부착하세요.' },
  { en: 'Select Route QR', id: 'Pilih QR Rute', ko: '노선 QR 선택' },
  { en: 'Passengers scan this fixed Route QR when boarding', id: 'Penumpang memindai QR Rute tetap ini saat naik bus', ko: '승객이 탑승 시 이 고정 노선 QR을 스캔합니다' },
  { en: 'Scan Bus Route QR', id: 'Scan QR Rute Bus', ko: '버스 노선 QR 스캔' },
  { en: 'Scan Fixed Route QR displayed on Bus / Driver', id: 'Pindai QR Rute Tetap yang ditampilkan di Bus / Supir', ko: '버스 또는 기사님이 표시한 고정 노선 QR 스캔' },
  { en: 'Or type Route QR (e.g. GF-ROUTE:BEKASI_BARAT_CAKUNG)', id: 'Atau ketik Kode QR Rute (mis. GF-ROUTE:BEKASI_BARAT_CAKUNG)', ko: '또는 노선 QR 코드 입력 (예: GF-ROUTE:BEKASI_BARAT_CAKUNG)' },
  { en: 'Confirm Boarding', id: 'Konfirmasi Naik Bus', ko: '탑승 확인' },
  { en: 'Already Boarded', id: 'Sudah Tercatat Naik Bus', ko: '이미 탑승 완료됨' },
  { en: 'Boarding Confirmed', id: 'Berhasil Check-In Naik Bus', ko: '탑승 체크인 완료' },
  { en: 'Unable to verify Route QR code.', id: 'Gagal memverifikasi kode QR Rute.', ko: '노선 QR 코드를 확인할 수 없습니다.' },
  { en: 'Camera access unavailable on this browser. Type the Route QR code manually below.', id: 'Akses kamera tidak tersedia di browser ini. Ketik kode QR Rute secara manual di bawah.', ko: '이 브라우저에서는 카메라를 사용할 수 없습니다. 아래에 노선 QR 코드를 직접 입력하세요.' },
  { en: 'Live QR auto-detect is not supported on this browser; type the GF-ROUTE code shown on the bus.', id: 'Deteksi QR otomatis belum didukung browser ini; ketik kode GF-ROUTE yang tertera di bus.', ko: '이 브라우저에서는 실시간 QR 자동 인식을 지원하지 않습니다. 버스에 표시된 GF-ROUTE 코드를 입력하세요.' },
  { en: 'Tap QR to expand or scan the Bus Route QR displayed by the driver to board.', id: 'Ketuk QR untuk memperbesar atau pindai QR Rute Bus dari supir saat naik bus.', ko: 'QR을 탭하여 확대하거나 탑승 시 기사님이 보여주는 버스 노선 QR을 스캔하세요.' },
  { en: 'No-Show Rate', id: 'Rasio Tidak Hadir', ko: '미탑승률' },
  { en: 'On-Time SLA', id: 'Ketepatan Waktu SLA', ko: '정시 도착 SLA' },
  { en: 'Est. Monthly Cost', id: 'Est. Biaya Bulanan', ko: '예상 월 비용' },
  { en: 'Downsize Savings Potential', id: 'Potensi Hemat Downsize', ko: '다운사이즈 절감 잠재액' },
  { en: 'Bus Downsize Recommendations (BIG -> MEDIUM Bus)', id: 'Rekomendasi Downsize Bus (BIG -> MEDIUM Bus)', ko: '버스 소형화 추천 (대형 -> 중형)' },
  { en: 'All Big Bus routes have healthy utilization or need at least 2 published runs to evaluate.', id: 'Seluruh rute Big Bus sudah optimal atau memerlukan minimal 2 ritase terpublikasi untuk dievaluasi.', ko: '모든 대형 버스 노선의 탑승률이 양호하거나 평가를 위해 최소 2회 이상 운행이 필요합니다.' },
  { en: 'Switch from BIG_BUS (45) to MEDIUM_BUS (29) to optimize PO budget.', id: 'Alihkan dari BIG BUS (45) ke MEDIUM BUS (29) untuk menghemat anggaran PO.', ko: 'PO 예산 절감을 위해 대형 버스(45인승)에서 중형 버스(29인승)로 전환을 권장합니다.' },
  { en: 'Per-Route Seat Utilization', id: 'Utilisasi Kursi per Rute', ko: '노선별 좌석 이용률' },
  { en: 'No published runs recorded in this period yet.', id: 'Belum ada ritase terpublikasi pada periode ini.', ko: '이 기간에 게시된 운행 기록이 없습니다.' },
  { en: 'Workweek shuttle booking saved', id: 'Pemesanan bus 5 hari kerja tersimpan', ko: '평일 5일 셔틀 예약이 저장되었습니다' },
  { en: 'days booked', id: 'hari dipesan', ko: '일 예약됨' },
  { en: 'skipped', id: 'dilewati', ko: '건너뜀' },
  { en: 'Single Day', id: '1 Hari', ko: '1일 예약' },
  { en: '5 Workdays (Mon–Fri)', id: '5 Hari Kerja (Sen–Jum)', ko: '평일 5일 (월–금)' },
  { en: 'Booking closed', id: 'Pemesanan ditutup', ko: '예약 마감' },
  { en: 'before departure', id: 'sebelum berangkat', ko: '출발 전' },
  { en: 'Confirm 5-Workday Seat Order', id: 'Konfirmasi Pesan 5 Hari Kerja', ko: '평일 5일 좌석 예약 확인' },
  { en: 'Boarding Code', id: 'Kode Boarding', ko: '탑승 코드' },
  { en: 'Passenger checked in (Boarded).', id: 'Penumpang berhasil check-in (Naik Bus).', ko: '승객 탑승 체크인이 완료되었습니다.' },
  { en: 'Passenger marked as No-Show.', id: 'Penumpang ditandai Tidak Hadir (No-Show).', ko: '승객이 미탑승(No-Show) 처리되었습니다.' },
  { en: 'Failed to record boarding attendance.', id: 'Gagal mencatat kehadiran penumpang.', ko: '탑승 출석 기록에 실패했습니다.' },
  { en: 'Verify Ticket Code (e.g. GF-SHT-000001)', id: 'Cek Kode Tiket (cth. GF-SHT-000001)', ko: '티켓 코드 확인 (예: GF-SHT-000001)' },
  { en: 'Check-In Ticket', id: 'Check-In Tiket', ko: '티켓 체크인' },
  { en: 'Boarded', id: 'Naik Bus', ko: '탑승 완료' },
  { en: 'PENDING_FM_APPROVAL', id: 'Menunggu Approval FM', ko: 'FM 승인 대기' },
  { en: 'FM_APPROVED', id: 'Disetujui FM', ko: 'FM 승인됨' },
  { en: 'REVISION_REQUESTED', id: 'Revisi Diminta FM', ko: 'FM 수정 요청' },
  { en: 'VALID_BILLABLE', id: 'Valid (Ditagihkan)', ko: '정상 정산' },
  { en: 'SLA_LATE', id: 'Telat SLA', ko: 'SLA 지연' },
  { en: 'NO_GPS_EVIDENCE', id: 'Tanpa Bukti GPS', ko: 'GPS 증빙 없음' },
  { en: 'NOT_COMPLETED', id: 'Belum Selesai', ko: '미완료' },
  { en: 'EXCLUDED', id: 'Dicoret', ko: '제외됨' },
  { en: 'MATCHED', id: 'Cocok (Matched)', ko: '일치' },
  { en: 'DISCREPANCY', id: 'Selisih Tagihan', ko: '금액 차이' },
  { en: 'OVER_PO', id: 'Melebihi PO', ko: 'PO 초과' },
  { en: 'VERIFIED', id: 'Terverifikasi', ko: '검증됨' },
  { en: 'PAID', id: 'Lunas (Paid)', ko: '결제 완료' },
  { en: 'DISPUTED', id: 'Dispute / Selisih', ko: '이의 제기' },
  { en: 'ISSUED', id: 'Diterbitkan', ko: '발행됨' },
  { en: 'CLOSED', id: 'Ditutup', ko: '마감됨' },
  { en: 'PER_TRIP', id: 'Per Ritase', ko: '회당' },
  { en: 'MONTHLY_FIXED', id: 'Bulanan Tetap', ko: '월정액' },
  { en: 'HYBRID', id: 'Kombinasi', ko: '혼합' },
  { en: 'BOARDED', id: 'Naik Bus', ko: '탑승 완료' },
  { en: 'NO_SHOW', id: 'Tidak Hadir', ko: '미탑승' },
  { en: 'Locked', id: 'Terkunci', ko: '잠김' },
  { en: 'Used', id: 'Terpakai', ko: '사용' },
  { en: 'Save', id: 'Hemat', ko: '절감' },
  { en: 'left', id: 'tersisa', ko: '남음' },
  { en: 'Approved Main-Road & Toll-Exit Stops', id: 'Titik Jemput / Turun Jalan Utama & Pintu Tol', ko: '승인된 간선도로 및 톨게이트 정류장' },
  { en: 'Only TOLL_EXIT and PRIMARY_ARTERIAL locations may be added. Narrow residential roads are strictly blocked.', id: 'Hanya titik Pintu Tol dan Jalan Utama Arteri yang boleh ditambahkan. Gang/jalan sempit diblokir sistem.', ko: '톨게이트(TOLL_EXIT)와 간선도로(PRIMARY_ARTERIAL)만 추가할 수 있습니다. 좁은 주택가 도로는 차단됩니다.' },
  { en: 'Stop Name (e.g. Exit Tol Tambun)', id: 'Nama Titik (cth. Exit Tol Tambun)', ko: '정류장 이름 (예: Exit Tol Tambun)' },
  { en: 'Main Road Name (e.g. Jl. Sultan Hasanudin)', id: 'Nama Jalan Utama (cth. Jl. Sultan Hasanudin)', ko: '간선도로명 (예: Jl. Sultan Hasanudin)' },
  { en: 'Add Main-Road Stop', id: 'Tambah Titik Jalan Utama', ko: '간선도로 정류장 추가' },
  { en: 'Shuttle Bus GPS sharing is ONLINE', id: 'GPS Shuttle Bus sedang ONLINE', ko: '셔틀버스 GPS 공유 활성화됨' },
  { en: 'Shuttle Bus GPS sharing paused', id: 'GPS Shuttle Bus dijeda', ko: '셔틀버스 GPS 공유 일시 중지됨' },
  { en: 'Shuttle Bus trip started! Passengers notified with live GPS.', id: 'Perjalanan Bus Shuttle dimulai! Penumpang menerima notifikasi & GPS langsung.', ko: '셔틀버스 운행이 시작되었습니다! 탑승객에게 실시간 GPS 알림이 전송되었습니다.' },
  { en: 'Shuttle Bus run completed safely.', id: 'Perjalanan Bus Shuttle selesai dengan aman.', ko: '셔틀버스 운행이 안전하게 완료되었습니다.' },
  { en: 'Shuttle Bus Driver Console', id: 'Konsol Supir Bus Shuttle', ko: '셔틀버스 기사 콘솔' },
  { en: 'Stays signed in', id: 'Tetap login otomatis', ko: '자동 로그인 유지' },
  { en: 'Next Approved Main-Road Stop', id: 'Titik Jalan Utama Berikutnya', ko: '다음 간선도로 정류장' },
  { en: 'Loading assigned runs...', id: 'Memuat jadwal tugas bus...', ko: '배정 노선 불러오는 중...' },
  { en: 'No published Shuttle Bus runs assigned to your bus yet.', id: 'Belum ada jadwal Bus Shuttle yang dipublikasikan untuk bus Anda.', ko: '배정된 게시 셔틀버스 운행 일정이 없습니다.' },
  { en: '19:00 bus is waiting for OT schedule or > 7 passengers per single destination stop.', id: 'Bus 19:00 menunggu jadwal OT atau > 7 pemesan per satu titik tujuan.', ko: '19:00 버스는 OT 일정 또는 단일 목적지 7명 초과 예약을 대기 중입니다.' },
  { en: 'Failed to toggle OT schedule status.', id: 'Gagal mengubah status Jadwal OT.', ko: 'OT 일정 상태 변경에 실패했습니다.' },
  { en: 'Night OT Return (21:00)', id: 'Pulang OT Malam (21:00)', ko: '야간 OT 퇴근 (21:00)' },
  { en: 'NO DRAFTED BUS SCHEDULE YET', id: 'BELUM ADA JADWAL BUS YANG DI-DRAFT', ko: '편성된 버스 시간표가 없습니다' },
  // Shuttle Wave & Run Status Badges
  { en: 'OPEN', id: 'TERBUKA', ko: '접수 중' },
  { en: 'DRAFTED', id: 'DRAFT', ko: '임시 편성' },
  { en: 'PUBLISHED', id: 'DIPUBLIKASIKAN', ko: '게시됨' },
  { en: 'ORDERED', id: 'DIPESAN', ko: '예약됨' },
  { en: 'ASSIGNED', id: 'DITUGASKAN', ko: '배차됨' },
  { en: 'SCHEDULED', id: 'TERJADWAL', ko: '예정됨' },
  { en: 'ONLINE GPS', id: 'GPS ONLINE', ko: 'GPS 온라인' },
  { en: 'TOLL_EXIT', id: 'Pintu Tol', ko: '톨게이트' },
  { en: 'PRIMARY_ARTERIAL', id: 'Jalan Utama', ko: '간선도로' },
  { en: '+ Stop', id: '+ Titik', ko: '+ 정류장' },
  // Shift 1 & Shift 2 Default Wave Titles & Rule Notes
  { en: 'Shift 1 (07:00–16:10)', id: 'Shift 1 (07:00–16:10)', ko: '1교대 (07:00–16:10)' },
  { en: 'Shift 2 Main Prod (20:00–05:00)', id: 'Shift 2 Main Prod (20:00–05:00)', ko: '2교대 Main Prod (20:00–05:00)' },
  { en: 'Shift 2 SMD (22:00–07:00)', id: 'Shift 2 SMD (22:00–07:00)', ko: '2교대 SMD (22:00–07:00)' },
  { en: 'Shift 1 OT', id: 'Shift 1 OT', ko: '1교대 OT' },
  { en: 'Shift 1 To Work (Pick Up 04:30 • Arrive 06:30, Max 07:00)', id: 'Shift 1 Berangkat (Pick Up 04:30 • Tiba 06:30, Maks 07:00)', ko: '1교대 출근 (픽업 04:30 • 도착 06:30, 최대 07:00)' },
  { en: 'Endpoint pick-up 04:30 WIB • Guaranteed arrival at SEIN-P 06:30 (max 07:00)', id: 'Pick up ujung 04:30 WIB • Jaminan tiba SEIN-P 06:30 (maks 07:00)', ko: '기점 픽업 04:30 WIB • SEIN-P 06:30 도착 보장 (최대 07:00)' },
  { en: 'Shift 2 Main Prod To Work (Pick Up 18:00 • Shift 20:00–05:00)', id: 'Shift 2 Main Prod Berangkat (Pick Up 18:00 • Shift 20:00–05:00)', ko: '2교대 Main Prod 출근 (픽업 18:00 • 근무 20:00–05:00)' },
  { en: 'Pick-up 2 hrs before 20:00 WIB shift • Target arrival 19:30', id: 'Pick up 2 jam sebelum shift 20:00 WIB • Target tiba 19:30', ko: '20:00 WIB 교대 2시간 전 픽업 • 목표 도착 19:30' },
  { en: 'Shift 2 SMD To Work (Pick Up 20:00 • Shift 22:00–07:00)', id: 'Shift 2 SMD Berangkat (Pick Up 20:00 • Shift 22:00–07:00)', ko: '2교대 SMD 출근 (픽업 20:00 • 근무 22:00–07:00)' },
  { en: 'Pick-up 2 hrs before 22:00 WIB shift • Target arrival 21:30', id: 'Pick up 2 jam sebelum shift 22:00 WIB • Target tiba 21:30', ko: '22:00 WIB 교대 2시간 전 픽업 • 목표 도착 21:30' },
  { en: 'Shift 2 Main Prod Go Home (05:30 WIB)', id: 'Shift 2 Main Prod Pulang (05:30 WIB)', ko: '2교대 Main Prod 퇴근 (05:30 WIB)' },
  { en: 'Shift 2 Main Prod Return • Order-based routes (<7 pax merged same direction)', id: 'Kepulangan Shift 2 Main Prod • Rute dari pesanan (<7 org digabung satu arah)', ko: '2교대 Main Prod 퇴근 • 예약 기반 노선 (7명 미만 동일 방향 통합)' },
  { en: 'Shift 2 SMD Go Home (07:00 WIB)', id: 'Shift 2 SMD Pulang (07:00 WIB)', ko: '2교대 SMD 퇴근 (07:00 WIB)' },
  { en: 'Shift 2 SMD Return • Order-based routes (<7 pax merged same direction)', id: 'Kepulangan Shift 2 SMD • Rute dari pesanan (<7 org digabung satu arah)', ko: '2교대 SMD 퇴근 • 예약 기반 노선 (7명 미만 동일 방향 통합)' },
  { en: 'Shift 1 Normal Return (16:35 WIB)', id: 'Shift 1 Pulang Normal (16:35 WIB)', ko: '1교대 정상 퇴근 (16:35 WIB)' },
  { en: 'Shift 1 normal schedule • Stops with < 7 pax merged same direction', id: 'Jadwal normal Shift 1 • Pemesan < 7 org per tujuan digabung satu arah', ko: '1교대 정상 시간표 • 목적지별 7명 미만 동일 방향 통합' },
  { en: 'Shift 1 OT / Overtime Return (19:00 WIB)', id: 'Shift 1 Pulang OT / Lembur (19:00 WIB)', ko: '1교대 OT / 잔업 퇴근 (19:00 WIB)' },
  { en: 'Active only if OT schedule is enabled or > 7 passengers book a single destination', id: 'Aktif jika jadwal OT atau pemesan > 7 org pada satu titik tujuan', ko: 'OT 일정 활성화 또는 단일 목적지 7명 초과 예약 시에만 운행' },
  // Remaining App.tsx, ReceiptReportSheet & ReportPreviewModal keys
  { en: 'Reset', id: 'Reset', ko: '초기화' },
  { en: 'Loading...', id: 'Memuat...', ko: '불러오는 중...' },
  { en: 'e.g. Executive Escort, VIP Airport Transfer...', id: 'cth. Pengawalan Eksekutif, Antar Jemput VIP Bandara...', ko: '예: 임원 의전, VIP 공항 픽업...' },
  { en: 'Additional instructions for driver / Head of WS...', id: 'Instruksi tambahan untuk pengemudi / Head of WS...', ko: '기사 / Head of WS 추가 지시사항...' },
  { en: 'e.g. Moved residence to Cikarang Selatan', id: 'cth. Pindah domisili ke Cikarang Selatan', ko: '예: 치카랑 남부로 이사' },
  { en: 'e.g. Permanent home starting point', id: 'cth. Titik awal keberangkatan rumah tetap', ko: '예: 상시 자택 출발 지점' },
  { en: 'Reason', id: 'Alasan', ko: '사유' },
  { en: 'Parking & Toll Receipts (1-Page A4 PDF)', id: 'Struk Parkir & Tol (1 Halaman A4 PDF)', ko: '주차 및 통행료 영수증 (A4 1페이지 PDF)' },
  { en: 'Parking & Toll Struk (1-Page A4 PDF)', id: 'Struk Parkir & Tol (1 Halaman A4 PDF)', ko: '주차 및 통행료 영수증 (A4 1페이지 PDF)' },
  { en: 'Verified', id: 'Terverifikasi', ko: '검증됨' },
  { en: 'Unofficial Parking', id: 'Parkir Liar', ko: '비공식 주차' },
  { en: 'Unofficial Parking (No Receipt)', id: 'Parkir Liar (Tanpa Struk)', ko: '비공식 주차 (영수증 없음)' },
  { en: 'Parking Without Receipt', id: 'Parkir Tanpa Struk', ko: '영수증 없는 주차' },
  { en: 'Stop confirmed!', id: 'Singgah dikonfirmasi!', ko: '정차가 확인되었습니다!' },
  { en: 'Standby / Non-Trip', id: 'Siaga / Non-Perjalanan', ko: '대기 / 비운행' },
  { en: 'Unable to generate the report. Check your connection and try again.', id: 'Gagal membuat laporan. Periksa koneksi Anda dan coba lagi.', ko: '보고서를 생성할 수 없습니다. 연결을 확인 후 다시 시도하세요.' },
  { en: 'Unable to download the PDF report. Check your connection and try again.', id: 'Gagal mengunduh laporan PDF. Periksa koneksi Anda dan coba lagi.', ko: 'PDF 보고서를 다운로드할 수 없습니다. 연결을 확인 후 다시 시도하세요.' },
  { en: '1-Page A4 Receipt Reimbursement Summary (Parking & Tolls)', id: 'Ringkasan Reimburse Struk 1 Halaman A4 (Parkir & Tol)', ko: 'A4 1페이지 주차·통행료 영수증 정산 요약' },
  { en: '1-Page A4 Reimburse Struk Summary (Parking & Tolls)', id: 'Ringkasan Reimburse Struk 1 Halaman A4 (Parkir & Tol)', ko: 'A4 1페이지 주차·통행료 영수증 정산 요약' },
  { en: 'Preparing A4 PDF...', id: 'Menyiapkan PDF A4...', ko: 'A4 PDF 준비 중...' },
  { en: 'Print / Save 1-Page A4 PDF', id: 'Cetak / Simpan 1 Halaman A4 PDF', ko: 'A4 1페이지 PDF 인쇄/저장' },
  { en: 'Downloading...', id: 'Mengunduh...', ko: '다운로드 중...' },
  { en: 'Download PDF', id: 'Unduh PDF', ko: 'PDF 다운로드' },
  { en: 'Parking & Toll (Receipt Reimbursement)', id: 'Parkir & Tol (Reimburse Struk)', ko: '주차 및 통행료 (영수증 정산)' },
  { en: 'All Drivers', id: 'Semua Pengemudi', ko: '전체 기사' },
  { en: 'All Trips', id: 'Semua Perjalanan', ko: '전체 운행' },
  { en: 'All Drivers • All Trips', id: 'Semua Driver • Semua Trip', ko: '전체 기사 • 전체 운행' },
  { en: 'Digital Receipt Summary — Parking & Tolls', id: 'Struk Digital Transaksi Parkir & Tol', ko: '디지털 영수증 요약 — 주차 및 통행료' },
  { en: 'Digital Receipt Summary — Operational Expenses', id: 'Struk Digital Transaksi Operasional', ko: '디지털 영수증 요약 — 운영 경비' },
  { en: 'A4 Receipts', id: 'Struk A4', ko: 'A4 영수증' },
  { en: 'Custom schedule', id: 'Jadwal khusus', ko: '사용자 지정 일정' },
  { en: 'Only 1 destination can be scheduled', id: 'Cuma bisa jadwalin ke 1 tujuan', ko: '예약은 1개 목적지만 가능합니다' },
  { en: 'Multi-stop active: add intermediate stops along your route.', id: 'Multi-tujuan aktif: Masukkan titik singgah pada rute perjalanan.', ko: '다중 경유 활성화됨: 경로에 경유지를 추가하세요.' },
  { en: 'Trip Purpose is required.', id: 'Tujuan perjalanan (Purpose) wajib diisi.', ko: '운행 목적(Purpose)은 필수입니다.' },
  { en: 'At least 1 passenger is required.', id: 'Minimal 1 penumpang wajib diisi.', ko: '최소 1명의 탑승자가 필요합니다.' },
  { en: 'Trip Purpose is required. Please select or type your trip purpose before booking.', id: 'Tujuan perjalanan (Trip Purpose) wajib diisi. Silakan pilih atau ketik tujuan perjalanan Anda sebelum memesan.', ko: '운행 목적은 필수입니다. 예약 전에 운행 목적을 선택하거나 입력하세요.' },
  { en: 'Passenger list is required. Enter at least 1 passenger nickname.', id: 'Data penumpang (Passengers) wajib diisi. Masukkan minimal 1 nama panggilan penumpang.', ko: '탑승자 정보는 필수입니다. 최소 1명의 탑승자 이름을 입력하세요.' },
  { en: 'This Android app version does not support direct printing yet. Use "Download PDF" or update to the latest version.', id: 'Versi aplikasi Android ini belum mendukung cetak langsung. Gunakan "Download PDF" atau perbarui aplikasi ke versi terbaru.', ko: '이 Android 앱 버전은 직접 인쇄를 지원하지 않습니다. "PDF 다운로드"를 사용하거나 최신 버전으로 업데이트하세요.' },
  { en: 'Print dialog is unavailable on this device. Please use "Download PDF".', id: 'Dialog cetak tidak tersedia di perangkat ini. Gunakan "Download PDF".', ko: '이 기기에서는 인쇄 대화상자를 사용할 수 없습니다. "PDF 다운로드"를 사용하세요.' },
  { en: 'Failed to download PDF. Please check your connection and try again.', id: 'Gagal mengunduh PDF. Periksa koneksi lalu coba lagi.', ko: 'PDF 다운로드에 실패했습니다. 연결을 확인 후 다시 시도하세요.' },
  { en: 'Weekly fuel, toll & parking top-up', id: 'Top-up mingguan BBM, tol & parkir', ko: '주간 주유·통행료·주차 충전' },
  { en: 'Verify toll / parking fare', id: 'Verifikasi tarif tol / parkir', ko: '통행료 / 주차 요금 확인' },
  { en: 'Approved for this week operations', id: 'Disetujui untuk operasional minggu ini', ko: '이번 주 운행 자금 승인됨' },
  { en: 'Passenger buying drinks / short break', id: 'Penumpang beli minum / istirahat sebentar', ko: '탑승객 음료 구매 / 잠시 휴식' },
  { en: 'Roadside Parking', id: 'Parkir Pinggir Jalan', ko: '노상 주차' },
  { en: 'Shophouse Parking', id: 'Parkir Area Ruko', ko: '상가 주차' },
  { en: 'Project Site Parking', id: 'Parkir Area Proyek', ko: '현장 주차' },
  { en: 'Building Parking', id: 'Parkir Gedung', ko: '건물 주차장' },
  { en: 'Mall Parking', id: 'Parkir Mall', ko: '쇼핑몰 주차장' },
  { en: 'Airport Parking', id: 'Parkir Bandara', ko: '공항 주차장' },
  { en: 'Car Wash', id: 'Cuci Mobil', ko: '세차' },
  { en: 'Tire Air Refill', id: 'Tambah Angin', ko: '타이어 공기압 주입' },
  { en: 'Tire Patch', id: 'Tambal Ban', ko: '타이어 펑크 수리' },
  { en: 'Official Parking (Scan) & Unofficial Parking (No Receipt)', id: 'Parkir Resmi (Scan) & Parkir Liar (Tanpa Struk)', ko: '공식 주차(스캔) 및 비공식 주차(영수증 없음)' },
  { en: 'Toll Road & E-Toll Transactions', id: 'Transaksi Jalan Tol & E-Toll', ko: '고속도로 통행료 및 E-Toll 결제' },
  { en: 'Gasoline Vehicle Refueling', id: 'Pengisian BBM Kendaraan Bensin', ko: '가솔린 차량 주유' },
  { en: 'Electric Vehicle (EV) Only', id: 'Khusus Mobil Listrik (Electric Vehicle)', ko: '전기차(EV) 전용' },
  { en: 'Car Wash, Tire Air, Tire Patch, etc.', id: 'Cuci Mobil, Tambah Angin, Tambal Ban, dll.', ko: '세차, 공기압, 타이어 수리 등' },
  { en: 'Routine Service, Workshop & Spare Parts', id: 'Servis Berkala, Bengkel & Suku Cadang', ko: '정기 점검, 정비소 및 부품' },
  { en: 'Trip', id: 'Perjalanan', ko: '운행' },
  { en: 'Parking', id: 'Parkir', ko: '주차' },
  { en: 'Toll', id: 'Tol', ko: '통행료' },
  { en: 'Fuel', id: 'Bensin', ko: '주유' },
  { en: 'Maintenance & Service', id: 'Perawatan', ko: '차량 관리' },
  // Editable Bus Capacity, Flexible Bus Driver Placement & Passenger Live Tracking
  { en: 'Flexible Driver', id: 'Supir Fleksibel', ko: '유연 배차 기사' },
  { en: 'Capacity (Seats)', id: 'Kapasitas (Kursi)', ko: '정원 (좌석)' },
  { en: 'Flexible Driver Placement', id: 'Penempatan Supir Fleksibel', ko: '기사 유연 배치' },
  { en: 'Default Bus Driver', id: 'Supir Default Bus', ko: '기본 버스 기사' },
  { en: 'Pool', id: 'Pool Fleksibel', ko: '유연 풀' },
  { en: 'Flexible Pool', id: 'Pool Fleksibel', ko: '유연 풀' },
  { en: 'Run capacity & flexible driver saved.', id: 'Kapasitas rute & penempatan supir fleksibel tersimpan.', ko: '노선 정원 및 유연 기사 배치가 저장되었습니다.' },
  { en: 'Failed to update run capacity & driver.', id: 'Gagal memperbarui kapasitas rute & supir.', ko: '노선 정원 및 기사 배치 업데이트에 실패했습니다.' },
  { en: 'Apply', id: 'Terapkan', ko: '적용' },
  { en: 'Flexible Pool (Not Fixed to 1 Bus)', id: 'Pool Fleksibel (Tidak Fix 1 Bus)', ko: '유연 풀 (특정 버스 고정 안 함)' },
  { en: 'Default RUTE BUS Label', id: 'Label RUTE BUS Default', ko: '기본 버스 노선명' },
  { en: 'Bus capacity, route & docs saved.', id: 'Kapasitas bus, rute & dokumen tersimpan.', ko: '버스 정원, 노선 및 서류가 저장되었습니다.' },
  { en: 'Failed to save bus settings.', id: 'Gagal menyimpan pengaturan bus.', ko: '버스 설정 저장에 실패했습니다.' },
  { en: 'Save Bus', id: 'Simpan Bus', ko: '버스 저장' },
  { en: 'Active operating bus switched to', id: 'Armada bus aktif dipindahkan ke', ko: '운행 버스가 다음으로 변경됨:' },
  { en: 'Switched to Flexible Pool mode (follow FM/Admin per-run placement).', id: 'Beralih ke mode Pool Fleksibel (mengikuti penempatan per rute dari FM/Admin).', ko: '유연 풀 모드로 전환됨 (FM/관리자 노선별 배치 적용).' },
  { en: 'Failed to switch active bus.', id: 'Gagal mengganti armada bus aktif.', ko: '운행 버스 변경에 실패했습니다.' },
  { en: 'Active Operating Bus', id: 'Armada Bus Aktif', ko: '현재 운행 버스' },
  { en: 'Flexible Pool (Follow FM Dispatch)', id: 'Pool Fleksibel (Ikuti Penempatan FM)', ko: '유연 풀 (FM 배차 기준)' },
  { en: 'Drive Bus', id: 'Bawa Bus', ko: '운행 버스' },
  { en: 'Flexible Placement', id: 'Penempatan Fleksibel', ko: '유연 배치' },
  { en: 'Live Bus Position Tracking', id: 'Pelacakan Posisi Bus Langsung', ko: '실시간 버스 위치 추적' },
  { en: 'GPS LIVE', id: 'GPS LANGSUNG', ko: 'GPS 실시간' },
  { en: 'Waiting for GPS', id: 'Menunggu Sinyal GPS', ko: 'GPS 신호 대기 중' },
  { en: 'Your Stop', id: 'Titik Anda', ko: '내 정류장' },
  { en: 'Distance & Est. ETA', id: 'Jarak & Estimasi Tiba', ko: '거리 및 예상 도착시간' },
  { en: 'Next Stop', id: 'Titik Berikutnya', ko: '다음 정류장' },
  { en: 'Trip Completed', id: 'Perjalanan Selesai', ko: '운행 완료' },
  { en: 'Last GPS Update', id: 'Update GPS Terakhir', ko: '최근 GPS 업데이트' },
  { en: 'Focus My Bus', id: 'Fokus Bus Saya', ko: '내 버스 위치 보기' },
  { en: 'Expand Live Map', id: 'Perbesar Peta Langsung', ko: '실시간 지도 확대' },
  { en: 'Track My Bus', id: 'Lacak Bus Saya', ko: '내 버스 추적' },
  // QR Boarding, Geofencing, Delay/Breakdown Broadcast, Waitlist, WhatsApp Vendor Dispatch, Repeat No-Show & DB Backup
  { en: 'Backup Database (.db)', id: 'Backup Database (.db)', ko: '데이터베이스 백업 (.db)' },
  { en: 'SQLite database backup downloaded safely.', id: 'Backup database SQLite berhasil diunduh dengan aman.', ko: 'SQLite 데이터베이스 백업이 안전하게 다운로드되었습니다.' },
  { en: 'Failed to download SQLite backup.', id: 'Gagal mengunduh backup database SQLite.', ko: 'SQLite 백업 다운로드에 실패했습니다.' },
  { en: 'PO Vendor WhatsApp dispatch summary copied to clipboard!', id: 'Ringkasan dispatch WhatsApp PO Vendor disalin ke clipboard!', ko: 'PO 버스 업체용 WhatsApp 배차 요약이 클립보드에 복사되었습니다!' },
  { en: 'Copy Dispatch (WA)', id: 'Salin Dispatch (WA)', ko: '배차 요약 복사 (WA)' },
  { en: 'Share to PO Vendor (WA)', id: 'Kirim ke PO Vendor (WA)', ko: 'PO 업체 전송 (WA)' },
  { en: 'Bus Delay Alert', id: 'Peringatan Keterlambatan Bus', ko: '버스 지연 알림' },
  { en: 'Bus incident alert cleared.', id: 'Peringatan kendala bus telah diselesaikan.', ko: '버스 이상 알림이 해제되었습니다.' },
  { en: 'Alert broadcast sent to', id: 'Siaran peringatan dikirim ke', ko: '긴급 알림 전송 완료:' },
  { en: 'passengers & Fleet Manager.', id: 'penumpang & Fleet Manager.', ko: '명의 탑승객 및 차량 관리자.' },
  { en: 'Failed to send bus incident alert.', id: 'Gagal mengirim peringatan kendala bus.', ko: '버스 이상 알림 전송에 실패했습니다.' },
  { en: 'Camera access unavailable on this browser. Type ticket code manually.', id: 'Akses kamera tidak tersedia di browser ini. Ketik kode tiket secara manual.', ko: '이 브라우저에서는 카메라에 접근할 수 없습니다. 탑승권 코드를 직접 입력하세요.' },
  { en: 'Live QR auto-detect is not supported on this browser; type the GF-SHT code shown below the QR.', id: 'Deteksi QR otomatis belum didukung browser ini; ketik kode GF-SHT di bawah QR.', ko: '이 브라우저는 실시간 QR 자동 인식을 지원하지 않습니다. QR 아래의 GF-SHT 코드를 입력하세요.' },
  { en: 'Unable to open camera for QR scanning.', id: 'Tidak dapat membuka kamera untuk scan QR.', ko: 'QR 스캔용 카메라를 열 수 없습니다.' },
  { en: 'Report Delay / Breakdown', id: 'Lapor Terlambat / Mogok', ko: '지연 / 고장 신고' },
  { en: 'Bus Breakdown / Unit Replacement', id: 'Bus Mogok / Penggantian Armada', ko: '버스 고장 / 차량 교체' },
  { en: 'Heavy Traffic / Delayed', id: 'Macet Parah / Terlambat', ko: '교통 체증 / 지연' },
  { en: 'Bus Breakdown / Need Replacement', id: 'Bus Mogok / Butuh Bus Pengganti', ko: '버스 고장 / 대체 버스 필요' },
  { en: 'Back on Track (Clear Alert)', id: 'Kembali Normal (Hapus Peringatan)', ko: '정상 운행 복귀 (알림 해제)' },
  { en: 'Reason (e.g. Macet Tol Cikarang KM 31 / Ganti bus cadangan)', id: 'Alasan (cth. Macet Tol Cikarang KM 31 / Ganti bus cadangan)', ko: '사유 (예: 치카랑 톨 정체 KM 31 / 예비 버스 교체)' },
  { en: 'Substitute bus plate (optional)', id: 'Plat bus pengganti (opsional)', ko: '대체 버스 번호판 (선택)' },
  { en: 'Broadcast Alert', id: 'Kirim Siaran Peringatan', ko: '긴급 알림 발송' },
  { en: 'Scan QR', id: 'Scan QR', ko: 'QR 스캔' },
  { en: 'Point camera at Passenger QR Boarding Pass', id: 'Arahkan kamera ke QR Tiket Boarding Penumpang', ko: '탑승객의 QR 탑승권에 카메라를 비추세요' },
  { en: 'WAITLISTED', id: 'DAFTAR TUNGGU', ko: '대기 명단' },
  { en: 'DELAYED', id: 'TERLAMBAT', ko: '지연' },
  { en: 'BREAKDOWN', id: 'MOGOK', ko: '고장' },
  { en: 'QR Boarding Pass', id: 'Tiket Boarding QR', ko: 'QR 탑승권' },
  { en: 'Show QR code to Bus Driver for 1-second check-in', id: 'Tunjukkan QR ke Supir Bus untuk check-in 1 detik', ko: '1초 체크인을 위해 버스 기사에게 QR 코드를 보여주세요' },
  { en: 'Repeat No-Show Reliability Report', id: 'Laporan Kedisiplinan No-Show Berulang', ko: '반복 노쇼(No-Show) 현황 리포트' },
  { en: 'No passenger no-shows recorded in this period.', id: 'Tidak ada penumpang No-Show tercatat pada periode ini.', ko: '해당 기간에 기록된 노쇼 탑승객이 없습니다.' },
  { en: 'Bus is currently full; you will be auto-confirmed if a seat opens.', id: 'Bus saat ini penuh; Anda akan otomatis terkonfirmasi jika ada kursi kosong.', ko: '현재 버스가 만석입니다. 빈 좌석이 생기면 자동으로 확정됩니다.' },
  { en: "What's New in GalaxyFleet", id: 'Apa yang Baru di GalaxyFleet', ko: 'GalaxyFleet 새 기능 안내' },
  { en: 'View latest release notes & app updates', id: 'Lihat catatan rilis & pembaruan aplikasi terbaru', ko: '최신 릴리스 노트 및 앱 업데이트 보기' },
  { en: 'Shuttle Bus Driver (Charter Bus / PO Vendor)', id: 'Pengemudi Bus Karyawan (Bus Carter / PO Vendor)', ko: '셔틀버스 기사 (전세버스 / 운수사)' },
  { en: 'Bus Vendor / Bus Code (Optional)', id: 'PO Bus / Kode Bus (Opsional)', ko: '버스 운수사 / 버스 코드 (선택)' },
  { en: 'Helps Fleet Manager verify your PO Bus and assign you quickly.', id: 'Membantu Fleet Manager memverifikasi PO Bus dan menetapkan armada Anda lebih cepat.', ko: '차량 관리자가 운수사를 확인하고 빠르게 배차할 수 있도록 돕습니다.' },
  { en: 'Pending Bus Driver Registrations', id: 'Pendaftaran Pengemudi Bus Menunggu Persetujuan', ko: '승인 대기 중인 셔틀버스 기사 등록' },
  { en: 'Self-registered charter bus drivers awaiting Fleet Manager or Admin verification.', id: 'Pengemudi bus carter yang mendaftar mandiri menunggu persetujuan Fleet Manager atau Admin.', ko: '차량 관리자 또는 시스템 관리자의 승인을 기다리는 자체 등록 셔틀버스 기사입니다.' },
  { en: 'Shuttle Bus Driver approved and assigned.', id: 'Pengemudi Bus Karyawan berhasil disetujui dan ditugaskan.', ko: '셔틀버스 기사가 승인 및 배정되었습니다.' },
  { en: 'Shuttle Bus Driver registration declined.', id: 'Pendaftaran Pengemudi Bus Karyawan ditolak.', ko: '셔틀버스 기사 등록이 거절되었습니다.' },
  { en: 'Pending Approval', id: 'Menunggu Persetujuan', ko: '승인 대기' },
];

/**
 * Legacy compatibility export
 */
export const DICTIONARY: Record<string, { id: string; ko: string }> = {};
for (const item of TRANSLATION_ITEMS) {
  DICTIONARY[item.en] = { id: item.id, ko: item.ko };
}

// Fast Bidirectional & Tridirectional Index
const TRANSLATION_MAP = new Map<string, TranslationItem>();

function registerEntry(entry: TranslationItem) {
  const keys = [entry.en, entry.id, entry.ko];
  for (const k of keys) {
    if (!k) continue;
    const trimmed = k.trim();
    TRANSLATION_MAP.set(trimmed, entry);
    TRANSLATION_MAP.set(trimmed.toLowerCase(), entry);

    // Also index core text without trailing punctuation (*, :, ...)
    const stripped = trimmed.replace(/[:*.]+$/, '').trim();
    if (stripped && stripped !== trimmed) {
      if (!TRANSLATION_MAP.has(stripped)) TRANSLATION_MAP.set(stripped, entry);
      if (!TRANSLATION_MAP.has(stripped.toLowerCase())) TRANSLATION_MAP.set(stripped.toLowerCase(), entry);
    }
  }
}

for (const item of TRANSLATION_ITEMS) {
  registerEntry(item);
}

// Informal & legacy aliases map strictly forward to canonical entries without clobbering English reverse mappings
const PHRASE_ALIASES: Array<[string, string]> = [
  ['Perkiraan waktu jemput', 'Pickup time estimate'],
  ['Gak jadi', 'Cancel'],
  ['Jadwalin', 'Schedule'],
  ['Parkir Liar (No Receipt)', 'Unofficial Parking (No Receipt)'],
  ['Parkir Liar / Parking', 'Unofficial Parking / Parking'],
  ['Parking & Toll Struk (1-Page A4 PDF)', 'Parking & Toll Receipts (1-Page A4 PDF)'],
  ['1-Page A4 Reimburse Struk Summary (Parking & Tolls)', '1-Page A4 Receipt Reimbursement Summary (Parking & Tolls)'],
  ['Free Ganjil-Genap (EV)', 'Odd-Even Exempt (EV)'],
  ['Ganjil-Genap Exempt', 'Odd-Even Exempt'],
  ['Ganjil Match', 'Odd Match'],
  ['Genap Match', 'Even Match'],
  ['SEIN-P -> Pulang', 'Go Home'],
  ['Berangkat -> SEIN-P', 'To Work'],
];
for (const [alias, canonicalEn] of PHRASE_ALIASES) {
  const canonical = TRANSLATION_MAP.get(canonicalEn);
  if (canonical) {
    TRANSLATION_MAP.set(alias, canonical);
    TRANSLATION_MAP.set(alias.toLowerCase(), canonical);
  }
}

/**
 * Dynamic pattern translators for interpolated strings with numbers/names
 */
const DYNAMIC_PATTERNS: Array<{
  regex: RegExp;
  render: (match: RegExpExecArray, lang: SupportedLang) => string;
}> = [
  {
    regex: /^Available\s*•\s*(\d+)\s*Cars?$/i,
    render: (m, l) => (l === 'id' ? `Tersedia • ${m[1]} Unit` : l === 'ko' ? `이용 가능 • ${m[1]}대` : `Available • ${m[1]} Cars`),
  },
  {
    regex: /^(\d+)\s+Cars?\s+Available$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} Mobil Tersedia` : l === 'ko' ? `이용 가능 ${m[1]}대` : Number(m[1]) === 1 ? '1 Car Available' : `${m[1]} Cars Available`),
  },
  {
    regex: /^Tersedia\s*•\s*(\d+)\s*Unit$/i,
    render: (m, l) => (l === 'id' ? `Tersedia • ${m[1]} Unit` : l === 'ko' ? `이용 가능 • ${m[1]}대` : `Available • ${m[1]} Cars`),
  },
  {
    regex: /^Booking Approval #(\d+)$/i,
    render: (m, l) => (l === 'id' ? `Persetujuan Pemesanan #${m[1]}` : l === 'ko' ? `예약 승인 #${m[1]}` : `Booking Approval #${m[1]}`),
  },
  {
    regex: /^Persetujuan Pemesanan #(\d+)$/i,
    render: (m, l) => (l === 'id' ? `Persetujuan Pemesanan #${m[1]}` : l === 'ko' ? `예약 승인 #${m[1]}` : `Booking Approval #${m[1]}`),
  },
  {
    regex: /^Arrival ETA (.+)$/i,
    render: (m, l) => (l === 'id' ? `Estimasi Tiba ${m[1]}` : l === 'ko' ? `도착 예정 ${m[1]}` : `Arrival ETA ${m[1]}`),
  },
  {
    regex: /^Estimasi Tiba (.+)$/i,
    render: (m, l) => (l === 'id' ? `Estimasi Tiba ${m[1]}` : l === 'ko' ? `도착 예정 ${m[1]}` : `Arrival ETA ${m[1]}`),
  },
  {
    regex: /^ETA (.+)$/i,
    render: (m, l) => (l === 'id' ? `Estimasi ${m[1]}` : l === 'ko' ? `예상 도착 ${m[1]}` : `ETA ${m[1]}`),
  },
  {
    regex: /^([\d.,]+)\s*km\s*•\s*~?(\d+)\s*min(?:s|\s*ride)?$/i,
    render: (m, l) =>
      l === 'id' ? `${m[1]} km • ~${m[2]} menit` : l === 'ko' ? `${m[1]} km • 약 ${m[2]}분` : `${m[1]} km • ~${m[2]} min ride`,
  },
  {
    regex: /^~?(\d+)\s*min ride$/i,
    render: (m, l) => (l === 'id' ? `~${m[1]} menit perjalanan` : l === 'ko' ? `약 ${m[1]}분 소요` : `~${m[1]} min ride`),
  },
  {
    regex: /^Trip #(\d+) approved by (.+?)! (.+)$/i,
    render: (m, l) =>
      l === 'id'
        ? `Perjalanan #${m[1]} disetujui oleh ${m[2]}! Dikunci & menunggu persetujuan berikutnya.`
        : l === 'ko'
        ? `운행 #${m[1]}이(가) ${m[2]}에 의해 승인되었습니다! 잠금 완료, 다음 승인 대기 중.`
        : `Trip #${m[1]} approved by ${m[2]}! ${m[3]}`,
  },
  {
    regex: /^Trip #(\d+) fully approved and dispatched!$/i,
    render: (m, l) =>
      l === 'id'
        ? `Perjalanan #${m[1]} telah disetujui penuh dan ditugaskan!`
        : l === 'ko'
        ? `운행 #${m[1]} 최종 승인 및 배차 완료!`
        : `Trip #${m[1]} fully approved and dispatched!`,
  },
  {
    regex: /^Trip #(\d+) rejected and vehicle schedule slot released\.$/i,
    render: (m, l) =>
      l === 'id'
        ? `Perjalanan #${m[1]} ditolak dan slot jadwal kendaraan dilepas.`
        : l === 'ko'
        ? `운행 #${m[1]}이(가) 거절되었으며 차량 일정이 해제되었습니다.`
        : `Trip #${m[1]} rejected and vehicle schedule slot released.`,
  },
  {
    regex: /^Showing (\d+) of (\d+) vehicles$/i,
    render: (m, l) =>
      l === 'id' ? `Menampilkan ${m[1]} dari ${m[2]} kendaraan` : l === 'ko' ? `전체 ${m[2]}대 중 ${m[1]}대 표시` : `Showing ${m[1]} of ${m[2]} vehicles`,
  },
  {
    regex: /^Menampilkan (\d+) dari (\d+) kendaraan$/i,
    render: (m, l) =>
      l === 'id' ? `Menampilkan ${m[1]} dari ${m[2]} kendaraan` : l === 'ko' ? `전체 ${m[2]}대 중 ${m[1]}대 표시` : `Showing ${m[1]} of ${m[2]} vehicles`,
  },
  {
    regex: /^전체 (\d+)대 중 (\d+)대 표시$/i,
    render: (m, l) =>
      l === 'id' ? `Menampilkan ${m[2]} dari ${m[1]} kendaraan` : l === 'ko' ? `전체 ${m[1]}대 중 ${m[2]}대 표시` : `Showing ${m[2]} of ${m[1]} vehicles`,
  },
  {
    regex: /^(\d+) trips? completed$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} perjalanan selesai` : l === 'ko' ? `${m[1]}건 운행 완료` : `${m[1]} trips completed`),
  },
  {
    regex: /^(\d+) perjalanan selesai$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} perjalanan selesai` : l === 'ko' ? `${m[1]}건 운행 완료` : `${m[1]} trips completed`),
  },
  {
    regex: /^([\d.,]+) km traveled$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} km ditempuh` : l === 'ko' ? `${m[1]} km 주행` : `${m[1]} km traveled`),
  },
  {
    regex: /^Booked Slots Today \((\d+)\):?$/i,
    render: (m, l) => (l === 'id' ? `Slot Dipesan Hari Ini (${m[1]}):` : l === 'ko' ? `오늘 예약된 슬롯 (${m[1]}):` : `Booked Slots Today (${m[1]}):`),
  },
  {
    regex: /^Fleet Register \((\d+) Cars — Edit Plate, Type & Standby\)$/i,
    render: (m, l) =>
      l === 'id'
        ? `Daftar Armada (${m[1]} Mobil — Ubah Pelat, Tipe & Siaga)`
        : l === 'ko'
        ? `차량 등록부 (${m[1]}대 — 번호판, 유형 및 대기 편집)`
        : `Fleet Register (${m[1]} Cars — Edit Plate, Type & Standby)`,
  },
  {
    regex: /^System Audit Trail \((\d+) Recorded Events\)$/i,
    render: (m, l) =>
      l === 'id'
        ? `Jejak Audit Sistem (${m[1]} Kejadian Tercatat)`
        : l === 'ko'
        ? `시스템 감사 로그 (${m[1]}건 기록됨)`
        : `System Audit Trail (${m[1]} Recorded Events)`,
  },
  {
    regex: /^Completed Trips Elapsed Driving Time \((\d+) Trips\)$/i,
    render: (m, l) =>
      l === 'id'
        ? `Waktu Tempuh Perjalanan Selesai (${m[1]} Perjalanan)`
        : l === 'ko'
        ? `완료된 운행 소요 시간 (${m[1]}건)`
        : `Completed Trips Elapsed Driving Time (${m[1]} Trips)`,
  },
  {
    regex: /^Confirm pickup point \(Spot ([A-Z])\)$/i,
    render: (m, l) =>
      l === 'id' ? `Konfirmasi titik jemput (Titik ${m[1]})` : l === 'ko' ? `픽업 위치 확인 (지점 ${m[1]})` : `Confirm pickup point (Spot ${m[1]})`,
  },
  {
    regex: /^Pickup spot \(([A-Z])\)$/i,
    render: (m, l) => (l === 'id' ? `Titik jemput (${m[1]})` : l === 'ko' ? `픽업 지점 (${m[1]})` : `Pickup spot (${m[1]})`),
  },
  {
    regex: /^Capacity:\s*(\d+) of (\d+) passengers$/i,
    render: (m, l) =>
      l === 'id' ? `Kapasitas: ${m[1]} dari ${m[2]} penumpang` : l === 'ko' ? `탑승 정원: ${m[2]}명 중 ${m[1]}명` : `Capacity: ${m[1]} of ${m[2]} passengers`,
  },
  {
    regex: /^Driver:\s*(.+)$/i,
    render: (m, l) => (l === 'id' ? `Pengemudi: ${m[1]}` : l === 'ko' ? `기사: ${m[1]}` : `Driver: ${m[1]}`),
  },
  {
    regex: /^Pengemudi:\s*(.+)$/i,
    render: (m, l) => (l === 'id' ? `Pengemudi: ${m[1]}` : l === 'ko' ? `기사: ${m[1]}` : `Driver: ${m[1]}`),
  },
  {
    regex: /^Passenger:\s*(.+)$/i,
    render: (m, l) => (l === 'id' ? `Penumpang: ${m[1]}` : l === 'ko' ? `탑승자: ${m[1]}` : `Passenger: ${m[1]}`),
  },
  {
    regex: /^Departing in (\d+) mins?!$/i,
    render: (m, l) => (l === 'id' ? `Berangkat dalam ${m[1]} menit!` : l === 'ko' ? `${m[1]}분 후 출발!` : `Departing in ${m[1]} mins!`),
  },
  {
    regex: /^Berangkat dalam (\d+) menit!$/i,
    render: (m, l) => (l === 'id' ? `Berangkat dalam ${m[1]} menit!` : l === 'ko' ? `${m[1]}분 후 출발!` : `Departing in ${m[1]} mins!`),
  },
  {
    regex: /^(\d+)분 후 출발!$/i,
    render: (m, l) => (l === 'id' ? `Berangkat dalam ${m[1]} menit!` : l === 'ko' ? `${m[1]}분 후 출발!` : `Departing in ${m[1]} mins!`),
  },
  {
    regex: /^(\d+) seats? available$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} kursi tersedia` : l === 'ko' ? `${m[1]}석 이용 가능` : `${m[1]} seats available`),
  },
  {
    regex: /^(\d+) kursi tersedia$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} kursi tersedia` : l === 'ko' ? `${m[1]}석 이용 가능` : `${m[1]} seats available`),
  },
  {
    regex: /^(\d+)석 이용 가능$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} kursi tersedia` : l === 'ko' ? `${m[1]}석 이용 가능` : `${m[1]} seats available`),
  },
  {
    regex: /^(\d+) pax$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} penumpang` : l === 'ko' ? `${m[1]}명` : `${m[1]} pax`),
  },
  {
    regex: /^(\d+) penumpang$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} penumpang` : l === 'ko' ? `${m[1]}명` : `${m[1]} pax`),
  },
  {
    regex: /^Recorded:\s*(.+)$/i,
    render: (m, l) => (l === 'id' ? `Tercatat: ${m[1]}` : l === 'ko' ? `기록됨: ${m[1]}` : `Recorded: ${m[1]}`),
  },
  {
    regex: /^Post-Event Pick-Up:\s*(.+)$/i,
    render: (m, l) => (l === 'id' ? `Penjemputan Kembali: ${m[1]}` : l === 'ko' ? `복귀 픽업: ${m[1]}` : `Post-Event Pick-Up: ${m[1]}`),
  },
  {
    regex: /^Type current odometer \(min (\d+) km\)$/i,
    render: (m, l) =>
      l === 'id'
        ? `Ketik odometer saat ini (min ${m[1]} km)`
        : l === 'ko'
        ? `현재 주행거리 입력 (최소 ${m[1]} km)`
        : `Type current odometer (min ${m[1]} km)`,
  },
  {
    regex: /^2\.\s*Type Start Odometer Manually \(km\)\s*\*\s*—\s*Min:\s*(\d+)\s*km$/i,
    render: (m, l) =>
      l === 'id'
        ? `2. Ketik Odometer Awal Manual (km) * — Min: ${m[1]} km`
        : l === 'ko'
        ? `2. 출발 주행거리 수동 입력 (km) * — 최소: ${m[1]} km`
        : `2. Type Start Odometer Manually (km) * — Min: ${m[1]} km`,
  },
  {
    regex: /^2\.\s*Type End Odometer Manually \(km\)\s*\*\s*—\s*Min:\s*(\d+)\s*km$/i,
    render: (m, l) =>
      l === 'id'
        ? `2. Ketik Odometer Akhir Manual (km) * — Min: ${m[1]} km`
        : l === 'ko'
        ? `2. 도착 주행거리 수동 입력 (km) * — 최소: ${m[1]} km`
        : `2. Type End Odometer Manually (km) * — Min: ${m[1]} km`,
  },
  // Shuttle Bus & Shift 1/2 / OT Bidirectional Dynamic Patterns
  {
    regex: /^~?([\d.,]+)\s*km\s+(?:dari tujuan Anda|from your destination)$/i,
    render: (m, l) =>
      l === 'id'
        ? `~${m[1]} km dari tujuan Anda`
        : l === 'ko'
        ? `목적지에서 약 ${m[1]} km`
        : `~${m[1]} km from your destination`,
  },
  {
    regex: /^Menunggu jadwal OT atau > 7 pemesan per satu titik \(maks saat ini:\s*(\d+)\s*org\)$/i,
    render: (m, l) =>
      l === 'id'
        ? `Menunggu jadwal OT atau > 7 pemesan per satu titik (maks saat ini: ${m[1]} org)`
        : l === 'ko'
        ? `OT 일정 또는 단일 정류장 7명 초과 대기 중 (현재 최대: ${m[1]}명)`
        : `Waiting for OT schedule or > 7 passengers per stop (current max: ${m[1]} pax)`,
  },
  {
    regex: /^Waiting for OT schedule or > 7 passengers per stop \(current max:\s*(\d+)\s*pax\)$/i,
    render: (m, l) =>
      l === 'id'
        ? `Menunggu jadwal OT atau > 7 pemesan per satu titik (maks saat ini: ${m[1]} org)`
        : l === 'ko'
        ? `OT 일정 또는 단일 정류장 7명 초과 대기 중 (현재 최대: ${m[1]}명)`
        : `Waiting for OT schedule or > 7 passengers per stop (current max: ${m[1]} pax)`,
  },
  {
    regex: /^Aktif Otomatis \((\d+)\s*org > 7 pada satu titik\)$/i,
    render: (m, l) =>
      l === 'id'
        ? `Aktif Otomatis (${m[1]} org > 7 pada satu titik)`
        : l === 'ko'
        ? `자동 활성화 (단일 정류장 ${m[1]}명 > 7명)`
        : `Auto-Active (${m[1]} pax > 7 at a single stop)`,
  },
  {
    regex: /^Auto-Active \((\d+)\s*pax > 7 at a single stop\)$/i,
    render: (m, l) =>
      l === 'id'
        ? `Aktif Otomatis (${m[1]} org > 7 pada satu titik)`
        : l === 'ko'
        ? `자동 활성화 (단일 정류장 ${m[1]}명 > 7명)`
        : `Auto-Active (${m[1]} pax > 7 at a single stop)`,
  },
  {
    regex: /^Bus 19:00 hanya beroperasi jika jadwal OT aktif atau ada lebih dari 7 pemesan pada satu titik tujuan \(maks saat ini:\s*(\d+)\s*orang\)\.?$/i,
    render: (m, l) =>
      l === 'id'
        ? `Bus 19:00 hanya beroperasi jika jadwal OT aktif atau ada lebih dari 7 pemesan pada satu titik tujuan (maks saat ini: ${m[1]} orang).`
        : l === 'ko'
        ? `19:00 버스는 OT 일정이 활성화되거나 단일 목적지 예약이 7명을 초과할 때만 운행합니다 (현재 최대: ${m[1]}명).`
        : `19:00 bus only operates when OT schedule is active or > 7 passengers book a single destination stop (current max: ${m[1]} pax).`,
  },
  {
    regex: /^Jadwal OT \((\d{2}:\d{2}) WIB\) diaktifkan\. Silakan klik Auto-Draft\.$/i,
    render: (m, l) =>
      l === 'id'
        ? `Jadwal OT (${m[1]} WIB) diaktifkan. Silakan klik Auto-Draft.`
        : l === 'ko'
        ? `OT 일정(${m[1]} WIB)이 활성화되었습니다. 자동 배차 생성을 클릭하세요.`
        : `OT Schedule (${m[1]} WIB) enabled. Click Auto-Draft Schedule.`,
  },
  {
    regex: /^OT Schedule \((\d{2}:\d{2}) WIB\) enabled\. Click Auto-Draft Schedule\.$/i,
    render: (m, l) =>
      l === 'id'
        ? `Jadwal OT (${m[1]} WIB) diaktifkan. Silakan klik Auto-Draft.`
        : l === 'ko'
        ? `OT 일정(${m[1]} WIB)이 활성화되었습니다. 자동 배차 생성을 클릭하세요.`
        : `OT Schedule (${m[1]} WIB) enabled. Click Auto-Draft Schedule.`,
  },
  {
    regex: /^Jadwal OT \((\d{2}:\d{2}) WIB\) dinonaktifkan \(hanya aktif jika > 7 orang per titik\)\.$/i,
    render: (m, l) =>
      l === 'id'
        ? `Jadwal OT (${m[1]} WIB) dinonaktifkan (hanya aktif jika > 7 orang per titik).`
        : l === 'ko'
        ? `OT 일정(${m[1]} WIB)이 비활성화되었습니다 (정류장당 7명 초과 시에만 활성).`
        : `OT Schedule (${m[1]} WIB) disabled (active only if > 7 pax per stop).`,
  },
  {
    regex: /^OT Schedule \((\d{2}:\d{2}) WIB\) disabled \(active only if > 7 pax per stop\)\.$/i,
    render: (m, l) =>
      l === 'id'
        ? `Jadwal OT (${m[1]} WIB) dinonaktifkan (hanya aktif jika > 7 orang per titik).`
        : l === 'ko'
        ? `OT 일정(${m[1]} WIB)이 비활성화되었습니다 (정류장당 7명 초과 시에만 활성).`
        : `OT Schedule (${m[1]} WIB) disabled (active only if > 7 pax per stop).`,
  },
  {
    regex: /^(\d+)\s+(?:Orders?|Pesanan)$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} Pesanan` : l === 'ko' ? `${m[1]}건 예약` : `${m[1]} ${Number(m[1]) === 1 ? 'Order' : 'Orders'}`),
  },
  {
    regex: /^(\d+)\s+(?:Seats?|Kursi)$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} Kursi` : l === 'ko' ? `${m[1]}석` : `${m[1]} ${Number(m[1]) === 1 ? 'Seat' : 'Seats'}`),
  },
  {
    regex: /^(\d+)\s+(?:Buses|Bus)$/i,
    render: (m, l) => (l === 'id' ? `${m[1]} Bus` : l === 'ko' ? `버스 ${m[1]}대` : `${m[1]} ${Number(m[1]) === 1 ? 'Bus' : 'Buses'}`),
  },
  {
    regex: /^(\d+)\/(\d+)\s+(?:Pax|Penumpang)$/i,
    render: (m, l) => (l === 'id' ? `${m[1]}/${m[2]} Penumpang` : l === 'ko' ? `${m[1]}/${m[2]}명` : `${m[1]}/${m[2]} Pax`),
  },
  {
    regex: /^Wave (\d{2}:\d{2}) WIB ready\.$/i,
    render: (m, l) => (l === 'id' ? `Gelombang ${m[1]} WIB siap.` : l === 'ko' ? `${m[1]} WIB 시간대가 준비되었습니다.` : `Wave ${m[1]} WIB ready.`),
  },
  {
    regex: /^Gelombang (\d{2}:\d{2}) WIB siap\.$/i,
    render: (m, l) => (l === 'id' ? `Gelombang ${m[1]} WIB siap.` : l === 'ko' ? `${m[1]} WIB 시간대가 준비되었습니다.` : `Wave ${m[1]} WIB ready.`),
  },
  {
    regex: /^Nama panggilan untuk Penumpang (\d+) wajib diisi\.$/i,
    render: (m, l) =>
      l === 'id'
        ? `Nama panggilan untuk Penumpang ${m[1]} wajib diisi.`
        : l === 'ko'
        ? `탑승자 ${m[1]}의 이름을 입력해 주세요.`
        : `Nickname for Passenger ${m[1]} is required.`,
  },
  {
    regex: /^Total Dana Terpakai \(Used\)\s*:\s*(.+?)\s*•\s*(\d+)\s*Struk$/i,
    render: (m, l) =>
      l === 'id'
        ? `Total Dana Terpakai : ${m[1]} • ${m[2]} Struk`
        : l === 'ko'
        ? `총 사용 금액 : ${m[1]} • 영수증 ${m[2]}건`
        : `Total Funds Used: ${m[1]} • ${m[2]} Receipts`,
  },
  {
    regex: /^PDF tersimpan di folder Download:\s*(.+)$/i,
    render: (m, l) =>
      l === 'id'
        ? `PDF tersimpan di folder Download: ${m[1]}`
        : l === 'ko'
        ? `Download 폴더에 PDF 저장됨: ${m[1]}`
        : `PDF saved to Downloads folder: ${m[1]}`,
  },
  {
    regex: /^Drivers:\s*(\d+)$/i,
    render: (m, l) => (l === 'id' ? `Pengemudi: ${m[1]}` : l === 'ko' ? `기사: ${m[1]}명` : `Drivers: ${m[1]}`),
  },
  {
    regex: /^Periode:\s*(.+)$/i,
    render: (m, l) => (l === 'id' ? `Periode: ${m[1]}` : l === 'ko' ? `기간: ${m[1]}` : `Period: ${m[1]}`),
  },
];

/**
 * Get current application language from storage or browser
 */
export function getCurrentLanguage(): SupportedLang {
  try {
    const saved = localStorage.getItem('gf_lang') as SupportedLang | null;
    if (saved && ['en', 'id', 'ko'].includes(saved)) {
      return saved;
    }
    const match = document.cookie.match(/(?:^|;\s*)googtrans=\/en\/(en|id|ko)/);
    if (match && ['en', 'id', 'ko'].includes(match[1])) {
      return match[1] as SupportedLang;
    }
    // Auto-detect Indonesian or Korean from browser
    if (typeof navigator !== 'undefined') {
      const navLang = (navigator.language || '').toLowerCase();
      if (navLang.startsWith('id')) return 'id';
      if (navLang.startsWith('ko')) return 'ko';
    }
  } catch {
    // Ignore storage/cookie access errors
  }
  return 'en';
}

function lookupCore(coreText: string, lang: SupportedLang): string | null {
  if (!coreText) return null;
  let entry = TRANSLATION_MAP.get(coreText) || TRANSLATION_MAP.get(coreText.toLowerCase());
  let suffix = '';
  if (!entry) {
    const punctMatch = coreText.match(/[:*.›→←]+$/);
    if (punctMatch) {
      suffix = punctMatch[0];
      const stripped = coreText.slice(0, -suffix.length).trim();
      entry = TRANSLATION_MAP.get(stripped) || TRANSLATION_MAP.get(stripped.toLowerCase());
    }
  }
  if (entry) {
    return `${entry[lang] || entry.en}${suffix}`;
  }

  // Check trailing parenthetical count e.g. "Pending Account Registrations (0)"
  const countMatch = coreText.match(/^(.+?)\s*(\(\d+[^)]*\))$/);
  if (countMatch) {
    const baseEntry = TRANSLATION_MAP.get(countMatch[1].trim()) || TRANSLATION_MAP.get(countMatch[1].trim().toLowerCase());
    if (baseEntry) {
      return `${baseEntry[lang] || baseEntry.en} ${countMatch[2]}`;
    }
  }

  for (const pat of DYNAMIC_PATTERNS) {
    const m = pat.regex.exec(coreText);
    if (m) {
      return pat.render(m, lang);
    }
  }

  return null;
}

/**
 * Translates any input string (English, Indonesian, or Korean) to target language
 */
export function t(text: string, targetLang?: SupportedLang): string {
  if (!text) return text;
  const lang = targetLang || getCurrentLanguage();

  const trimmed = text.trim();
  if (!trimmed) return text;

  const leadingSpaces = text.match(/^\s*/)?.[0] || '';
  const trailingSpaces = text.match(/\s*$/)?.[0] || '';

  // 1. Direct / pattern lookup
  const direct = lookupCore(trimmed, lang);
  if (direct !== null) {
    return `${leadingSpaces}${direct}${trailingSpaces}`;
  }

  // 2. Leading icon/symbol/step prefix preservation (e.g., "✓ Filled", "← Back", "1. Trip Category *")
  const prefixMatch = trimmed.match(/^((?:[✓✅⏳⚠️🚨⚡⛽🚗🅿️📋🕒📍🎯👤👥🔁✕+•←→🏢🛣️🔧]+|\d+\.)\s+)(.+)$/u);
  if (prefixMatch) {
    const translatedRest = lookupCore(prefixMatch[2].trim(), lang);
    if (translatedRest !== null) {
      return `${leadingSpaces}${prefixMatch[1]}${translatedRest}${trailingSpaces}`;
    }
  }

  // 3. Multi-segment separator translation (" • ", " · ", " — ")
  for (const sep of [' • ', ' · ', ' — ']) {
    if (trimmed.includes(sep)) {
      const parts = trimmed.split(sep);
      let changed = false;
      const mapped = parts.map((part) => {
        const tr = t(part, lang);
        if (tr !== part) changed = true;
        return tr;
      });
      if (changed) {
        return `${leadingSpaces}${mapped.join(sep)}${trailingSpaces}`;
      }
    }
  }

  // 4. "Label: Value" composite string translation (e.g. "Energy Type: Electric", "Odo: 12345 km")
  const colonIdx = trimmed.indexOf(': ');
  if (colonIdx > 1 && colonIdx < trimmed.length - 2) {
    const left = trimmed.slice(0, colonIdx).trim();
    const right = trimmed.slice(colonIdx + 2).trim();
    const leftTr = lookupCore(left, lang);
    const rightTr = lookupCore(right, lang);
    if (leftTr !== null || rightTr !== null) {
      return `${leadingSpaces}${leftTr ?? left}: ${rightTr ?? right}${trailingSpaces}`;
    }
  }

  return text;
}

/**
 * Safe cookie setter that works across localhost, cPanel, subdomains, and public suffixes
 */
function setGoogTransCookie(lang: SupportedLang) {
  try {
    if (lang === 'en') {
      document.cookie = 'googtrans=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/; SameSite=Lax';
      const host = window.location.hostname;
      if (host && host.includes('.')) {
        document.cookie = `googtrans=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/; domain=${host}; SameSite=Lax`;
      }
      return;
    }
    const cookieVal = `/en/${lang}`;
    document.cookie = `googtrans=${cookieVal}; path=/; SameSite=Lax`;
    const host = window.location.hostname;
    if (host && host.includes('.')) {
      document.cookie = `googtrans=${cookieVal}; path=/; domain=${host}; SameSite=Lax`;
      const parts = host.split('.');
      if (parts.length >= 3 && !['co.id', 'or.id', 'ac.id', 'go.id', 'com.sg'].includes(parts.slice(-2).join('.'))) {
        const rootDomain = `.${parts.slice(-2).join('.')}`;
        document.cookie = `googtrans=${cookieVal}; path=/; domain=${rootDomain}; SameSite=Lax`;
      }
    }
  } catch {
    // Ignore cookie errors
  }
}

/**
 * Trigger external Google Translate combo if loaded
 */
function triggerGoogleTranslateCombo(lang: SupportedLang): boolean {
  try {
    const combo = document.querySelector('select.goog-te-combo') as HTMLSelectElement | null;
    if (!combo) return false;
    const targetValue = lang === 'en' ? '' : lang;
    combo.value = targetValue;
    combo.dispatchEvent(new Event('change', { bubbles: true }));
    combo.dispatchEvent(new Event('input', { bubbles: true }));
    if (typeof (combo as any).onchange === 'function') {
      try {
        (combo as any).onchange();
      } catch {}
    }
    return true;
  } catch {
    return false;
  }
}

// WeakMaps to remember original text of nodes and attributes without leaking memory
const originalTextMap = new WeakMap<Node, string>();
const translatedByWalkerMap = new WeakMap<Node, string>();
const originalPlaceholderMap = new WeakMap<Element, string>();
const translatedPlaceholderMap = new WeakMap<Element, string>();
const originalTitleMap = new WeakMap<Element, string>();
const translatedTitleMap = new WeakMap<Element, string>();
let isTranslatingDom = false;

/**
 * High-performance DOM tree walker that translates text nodes in place
 */
export function translateDomTree(root: Node = document.body, lang: SupportedLang = getCurrentLanguage()) {
  if (typeof document === 'undefined' || !root || isTranslatingDom) return;
  isTranslatingDom = true;
  try {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node: Node) => {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;

        // Skip elements that should never be translated
        const tag = parent.tagName;
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'SVG'].includes(tag)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (parent.closest('.notranslate, [translate="no"], .goog-te-combo')) {
          return NodeFilter.FILTER_REJECT;
        }

        const val = node.nodeValue;
        if (!val || !val.trim()) return NodeFilter.FILTER_REJECT;

        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const nodesToUpdate: Array<{ node: Node; originalText: string }> = [];

    let currentNode = walker.nextNode();
    while (currentNode) {
      let original = originalTextMap.get(currentNode);
      const prevWalkerVal = translatedByWalkerMap.get(currentNode);
      const currentVal = currentNode.nodeValue || '';
      if (original === undefined) {
        original = currentVal;
        originalTextMap.set(currentNode, original);
      } else if (currentVal !== prevWalkerVal && currentVal !== original) {
        // React re-rendered this text node cleanly; adopt new text without reverting it
        original = currentVal;
        originalTextMap.set(currentNode, original);
        translatedByWalkerMap.delete(currentNode);
      }
      nodesToUpdate.push({ node: currentNode, originalText: original });
      currentNode = walker.nextNode();
    }

    for (const { node, originalText } of nodesToUpdate) {
      const translated = t(originalText, lang);
      const prevWalkerVal = translatedByWalkerMap.get(node);
      if (translated !== originalText) {
        if (node.nodeValue !== translated) {
          node.nodeValue = translated;
        }
        translatedByWalkerMap.set(node, translated);
      } else if (prevWalkerVal !== undefined && node.nodeValue === prevWalkerVal) {
        node.nodeValue = originalText;
        translatedByWalkerMap.delete(node);
      }
    }

    // Also translate input/textarea placeholders and element titles
    if (root instanceof Element || root instanceof Document) {
      const inputs = (root as Element).querySelectorAll?.('input[placeholder], textarea[placeholder]') || [];
      inputs.forEach((el) => {
        const htmlEl = el as HTMLInputElement | HTMLTextAreaElement;
        if (htmlEl.closest?.('.notranslate, [translate="no"]')) return;
        const curr = htmlEl.placeholder || '';
        let orig = originalPlaceholderMap.get(htmlEl);
        const prevTrans = translatedPlaceholderMap.get(htmlEl);
        if (orig === undefined || (curr !== prevTrans && curr !== orig)) {
          orig = curr;
          originalPlaceholderMap.set(htmlEl, orig);
          translatedPlaceholderMap.delete(htmlEl);
        }
        const translated = t(orig, lang);
        if (translated !== orig) {
          if (htmlEl.placeholder !== translated) htmlEl.placeholder = translated;
          translatedPlaceholderMap.set(htmlEl, translated);
        } else if (prevTrans !== undefined && curr === prevTrans) {
          htmlEl.placeholder = orig;
          translatedPlaceholderMap.delete(htmlEl);
        }
      });

      const titled = (root as Element).querySelectorAll?.('[title]') || [];
      titled.forEach((el) => {
        if (el.closest?.('.notranslate, [translate="no"]')) return;
        const curr = el.getAttribute('title') || '';
        let orig = originalTitleMap.get(el);
        const prevTrans = translatedTitleMap.get(el);
        if (orig === undefined || (curr !== prevTrans && curr !== orig)) {
          orig = curr;
          originalTitleMap.set(el, orig);
          translatedTitleMap.delete(el);
        }
        const translated = t(orig, lang);
        if (translated !== orig) {
          if (el.getAttribute('title') !== translated) el.setAttribute('title', translated);
          translatedTitleMap.set(el, translated);
        } else if (prevTrans !== undefined && curr === prevTrans) {
          el.setAttribute('title', orig);
          translatedTitleMap.delete(el);
        }
      });
    }
  } finally {
    isTranslatingDom = false;
  }
}

let mutationObserver: MutationObserver | null = null;
let debounceTimer: number | null = null;

/**
 * Initializes continuous live DOM translation observer for all languages
 */
export function startDomTranslationObserver() {
  if (typeof window === 'undefined' || mutationObserver) return;

  const currentLang = getCurrentLanguage();
  translateDomTree(document.body, currentLang);

  mutationObserver = new MutationObserver((mutations) => {
    if (isTranslatingDom) return;
    const lang = getCurrentLanguage();

    let hasRelevantChanges = false;
    for (const m of mutations) {
      if (m.type === 'childList' && m.addedNodes.length > 0) {
        hasRelevantChanges = true;
        break;
      }
      if (m.type === 'characterData' && m.target) {
        const prev = translatedByWalkerMap.get(m.target);
        if (m.target.nodeValue !== prev) {
          hasRelevantChanges = true;
          break;
        }
      }
    }

    if (hasRelevantChanges) {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        translateDomTree(document.body, lang);
      }, 40);
    }
  });

  mutationObserver.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
}

/**
 * Sets current language and triggers instant UI updates across React & DOM
 */
export function setAppLanguage(nextLang: SupportedLang) {
  try {
    localStorage.setItem('gf_lang', nextLang);
  } catch {}

  if (typeof document !== 'undefined') {
    document.documentElement.lang = nextLang;
  }

  setGoogTransCookie(nextLang);
  triggerGoogleTranslateCombo(nextLang);

  // Instantly translate DOM
  translateDomTree(document.body, nextLang);

  // Dispatch custom event for React components
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gf_language_change', { detail: { lang: nextLang } }));
    // Schedule post-React-render passes so newly rendered React text nodes also translate
    window.requestAnimationFrame?.(() => translateDomTree(document.body, nextLang));
    window.setTimeout(() => translateDomTree(document.body, nextLang), 60);
    window.setTimeout(() => translateDomTree(document.body, nextLang), 180);
  }
}

/**
 * React hook for consuming and updating language
 */
export function useAppLanguage(): {
  lang: SupportedLang;
  setLang: (l: SupportedLang) => void;
  t: (text: string) => string;
} {
  const [lang, setLangState] = useState<SupportedLang>(() => getCurrentLanguage());

  useEffect(() => {
    const handler = (e: Event) => {
      const customEvent = e as CustomEvent<{ lang: SupportedLang }>;
      if (customEvent.detail && customEvent.detail.lang) {
        setLangState(customEvent.detail.lang);
      } else {
        setLangState(getCurrentLanguage());
      }
    };

    window.addEventListener('gf_language_change', handler);
    return () => window.removeEventListener('gf_language_change', handler);
  }, []);

  const setLang = (next: SupportedLang) => {
    setLangState(next);
    setAppLanguage(next);
  };

  return {
    lang,
    setLang,
    t: (text: string) => t(text, lang),
  };
}

/**
 * Translates dynamic server-generated notification titles, bodies, and transfer/hitchhike
 * status messages into Indonesian (id) or Korean (ko) while preserving names, plates, routes, and quotes.
 */
export function translateNotificationText(rawText: string, lang: SupportedLang): string {
  const input = String(rawText || '');
  if (!input || lang === 'en') return input;

  // Strip any legacy leading 🔄 symbol cleanly when rendering
  let out = input.replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u26FF\s]+/u, '').trim();

  if (lang === 'id') {
    const replacements: Array<[RegExp, string]> = [
      [/Schedule Negotiation \(Cancel & Transfer\):/gi, 'Negosiasi Jadwal (Batal & Alihkan Slot):'],
      [/Schedule Negotiation \(Cancel Request\):/gi, 'Negosiasi Jadwal (Permintaan Batal/Alihkan):'],
      [/Schedule Negotiation \(Hitchhike Request\):/gi, 'Negosiasi Jadwal (Permintaan Nebeng):'],
      [/Hitchhike Request Accepted!?/gi, 'Permintaan Nebeng Diterima!'],
      [/Hitchhike Ride Accepted!?/gi, 'Permintaan Nebeng Diterima!'],
      [/Hitchhike Request Declined/gi, 'Permintaan Nebeng Ditolak'],
      [/Slot Transferred\s*[—–-]\s*Awaiting Approval/gi, 'Slot Dialihkan — Menunggu Persetujuan'],
      [/Cancellation Request Declined/gi, 'Permintaan Pembatalan/Pengalihan Ditolak'],
      [/Transferred Booking Requires Approval/gi, 'Booking Pengalihan Memerlukan Persetujuan'],
      [/Booking Approved & Dispatched!?/gi, 'Booking Disetujui & Pengemudi Ditugaskan!'],
      [/Booking Cancelled by Passenger/gi, 'Booking Dibatalkan oleh Penumpang'],
      [/Approved\/Pending Booking Cancelled/gi, 'Booking Disetujui/Menunggu Dibatalkan'],
      [/New Booking Request Pending Approval/gi, 'Permintaan Booking Baru Menunggu Persetujuan'],
      [/Fleet PWA Push Notification Active/gi, 'Notifikasi Push Fleet PWA Aktif'],
      [/is requesting to transfer your booking slot on/gi, 'meminta pengalihan slot booking Anda pada'],
      [/is requesting to negotiate your booking on/gi, 'meminta negosiasi/pengalihan booking Anda pada'],
      [/is requesting to hitchhike on your booking/gi, 'meminta nebeng pada booking Anda'],
      [/wants to hitchhike on your booking/gi, 'ingin nebeng pada booking Anda'],
      [/New Route \(Different Location\):/gi, 'Rute Baru (Lokasi Berbeda):'],
      [/New Route \(Same Location\):/gi, 'Rute Baru (Lokasi Sama):'],
      [/New Route:/gi, 'Rute Baru:'],
      [/New Passenger\(s\)/gi, 'Penumpang Baru'],
      [/Passenger\(s\) to add/gi, 'Penumpang yang ditambahkan'],
      [/Reason\s*\/\s*Message:/gi, 'Alasan / Pesan:'],
      [/\bPurpose:/gi, 'Keperluan:'],
      [/\bMessage:/gi, 'Pesan:'],
      [/\bRoute:/gi, 'Rute:'],
      [/\bPassengers:/gi, 'Penumpang:'],
      [/\bStatus:\s*Pending fresh approval from Fleet Manager \(FM\) & Head of WS \(HWS\)\./gi, 'Status: Menunggu persetujuan ulang dari Fleet Manager (FM) & Head of WS (HWS).'],
      [/Accept to cancel your booking and transfer this timeslot to them \(their booking will require fresh Fleet Manager & Head of WS approval\), or reject to keep your booking\./gi, 'Setujui untuk membatalkan booking Anda dan mengalihkan jadwal ini ke mereka (booking mereka memerlukan persetujuan ulang dari Fleet Manager & Head of WS), atau tolak untuk mempertahankan booking Anda.'],
      [/accepted your cancellation & transfer request!/gi, 'menyetujui permintaan pembatalan & pengalihan slot Anda!'],
      [/slot has been transferred to you as Booking #/gi, 'telah dialihkan kepada Anda sebagai Booking #'],
      [/accepted your hitchhike request on/gi, 'menerima permintaan nebeng Anda pada'],
      [/Added to passenger list:/gi, 'Ditambahkan ke daftar penumpang:'],
      [/declined your hitchhike request on/gi, 'menolak permintaan nebeng Anda pada'],
      [/declined your cancellation\/transfer request for/gi, 'menolak permintaan pembatalan/pengalihan Anda untuk'],
      [/Their booking remains active\./gi, 'Booking mereka tetap aktif.'],
      [/Action Required:\s*Fresh Stage 1 \(Fleet Operation PIC\) & Stage 2 \(Head of WS\) approval is required\./gi, 'Tindakan Diperlukan: Persetujuan ulang Tahap 1 (Fleet Operation PIC) & Tahap 2 (Head of WS) diperlukan.'],
      [/Cancellation & transfer request sent to /gi, 'Permintaan pembatalan & pengalihan slot terkirim ke '],
      [/Hitchhike request sent to /gi, 'Permintaan nebeng terkirim ke '],
      [/Push notifications enabled for /gi, 'Notifikasi push aktif untuk '],
      [/You will receive booking updates, reminders, and dispatch alerts\./gi, 'Anda akan menerima pembaruan booking, pengingat, dan info penugasan.'],
      [/Note:/gi, 'Catatan:'],
    ];
    for (const [re, rep] of replacements) {
      out = out.replace(re, rep);
    }
    return out;
  }

  if (lang === 'ko') {
    const replacements: Array<[RegExp, string]> = [
      [/Schedule Negotiation \(Cancel & Transfer\):/gi, '일정 협의 (취소 및 슬롯 양도):'],
      [/Schedule Negotiation \(Cancel Request\):/gi, '일정 협의 (취소/양도 요청):'],
      [/Schedule Negotiation \(Hitchhike Request\):/gi, '일정 협의 (합승 요청):'],
      [/Hitchhike Request Accepted!?/gi, '합승 요청이 수락되었습니다!'],
      [/Hitchhike Ride Accepted!?/gi, '합승 요청이 수락되었습니다!'],
      [/Hitchhike Request Declined/gi, '합승 요청이 거절되었습니다'],
      [/Slot Transferred\s*[—–-]\s*Awaiting Approval/gi, '슬롯 양도 완료 — 승인 대기 중'],
      [/Cancellation Request Declined/gi, '취소/양도 요청이 거절되었습니다'],
      [/Transferred Booking Requires Approval/gi, '양도된 예약 승인 필요'],
      [/Booking Approved & Dispatched!?/gi, '예약 승인 및 배차 완료!'],
      [/Booking Cancelled by Passenger/gi, '탑승자에 의해 예약 취소됨'],
      [/Approved\/Pending Booking Cancelled/gi, '승인/대기 예약 취소됨'],
      [/New Booking Request Pending Approval/gi, '신규 배차 요청 승인 대기'],
      [/Fleet PWA Push Notification Active/gi, 'Fleet PWA 푸시 알림 활성화됨'],
      [/is requesting to transfer your booking slot on/gi, '님이 다음 예약 슬롯 양도를 요청했습니다:'],
      [/is requesting to negotiate your booking on/gi, '님이 다음 예약에 대해 취소/양도 협의를 요청했습니다:'],
      [/is requesting to hitchhike on your booking/gi, '님이 다음 예약에 합승을 요청했습니다'],
      [/wants to hitchhike on your booking/gi, '님이 다음 예약에 합승을 요청했습니다'],
      [/New Route \(Different Location\):/gi, '새 경로 (다른 위치):'],
      [/New Route \(Same Location\):/gi, '새 경로 (동일 위치):'],
      [/New Route:/gi, '새 경로:'],
      [/New Passenger\(s\)/gi, '새 탑승자'],
      [/Passenger\(s\) to add/gi, '추가할 탑승자'],
      [/Reason\s*\/\s*Message:/gi, '사유 / 메시지:'],
      [/\bPurpose:/gi, '목적:'],
      [/\bMessage:/gi, '메시지:'],
      [/\bRoute:/gi, '경로:'],
      [/\bPassengers:/gi, '탑승자:'],
      [/\bStatus:\s*Pending fresh approval from Fleet Manager \(FM\) & Head of WS \(HWS\)\./gi, '상태: Fleet Manager(FM) 및 Head of WS(HWS)의 신규 승인 대기 중입니다.'],
      [/Accept to cancel your booking and transfer this timeslot to them \(their booking will require fresh Fleet Manager & Head of WS approval\), or reject to keep your booking\./gi, '승인하면 기존 예약이 취소되고 시간 슬롯이 양도됩니다(Fleet Manager 및 Head of WS의 신규 승인 필요). 거절하면 기존 예약이 유지됩니다.'],
      [/accepted your cancellation & transfer request!/gi, '님이 취소 및 슬롯 양도 요청을 수락했습니다!'],
      [/slot has been transferred to you as Booking #/gi, '슬롯이 예약 번호 #로 양도되었습니다: '],
      [/accepted your hitchhike request on/gi, '님이 다음 예약의 합승 요청을 수락했습니다:'],
      [/Added to passenger list:/gi, '탑승자 목록에 추가됨:'],
      [/declined your hitchhike request on/gi, '님이 다음 예약의 합승 요청을 거절했습니다:'],
      [/declined your cancellation\/transfer request for/gi, '님이 다음 예약의 취소/양도 요청을 거절했습니다:'],
      [/Their booking remains active\./gi, '기존 예약이 그대로 유지됩니다.'],
      [/Action Required:\s*Fresh Stage 1 \(Fleet Operation PIC\) & Stage 2 \(Head of WS\) approval is required\./gi, '조치 필요: 1단계(Fleet Operation PIC) 및 2단계(Head of WS) 신규 승인이 필요합니다.'],
      [/Cancellation & transfer request sent to /gi, '취소 및 슬롯 양도 요청을 전송했습니다: '],
      [/Hitchhike request sent to /gi, '합승 요청을 전송했습니다: '],
      [/Push notifications enabled for /gi, '푸시 알림이 활성화되었습니다: '],
      [/You will receive booking updates, reminders, and dispatch alerts\./gi, '예약 업데이트, 출발 알림 및 배차 안내를 받게 됩니다.'],
      [/Note:/gi, '메모:'],
    ];
    for (const [re, rep] of replacements) {
      out = out.replace(re, rep);
    }
    return out;
  }

  return out;
}

