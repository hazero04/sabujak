// 사부작사부작 - 실제 서비스 로직 (카카오맵 SDK + 카카오 로컬 API + Supabase 공유 백엔드)
(function () {
  var starPath = 'M12 2l2.4 6.9H22l-6 4.4 2.3 7-6.3-4.6L5.7 20.3l2.3-7-6-4.4h7.6z';
  function starSvg() { return '<svg viewBox="0 0 24 24"><path d="' + starPath + '"/></svg>'; }
  function medalSvg() { return '<svg viewBox="0 0 24 24"><path d="M9 2h2L9.6 9.6 7.3 8.1 9 2zM15 2h-2l1.4 7.6 2.3-1.5L15 2z"/><circle cx="12" cy="14.6" r="6.4"/></svg>'; }

  /* ================= Supabase (공유 회원/랭킹/리뷰 백엔드) ================= */
  var SUPABASE_URL = 'https://mwlxywxwyvidxasfsmix.supabase.co';
  var SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im13bHh5d3h3eXZpZHhhc2ZzbWl4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg3ODg2ODYsImV4cCI6MjEwNDM2NDY4Nn0.IvTpmvUECXBJAZL-OZd3RsBP9p6IoYa6y00UZsmeUoA';
  var sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  var PROFILE_COLS = 'id,name,hood,stamps,stamp_total,walks,dist_km,time_min';

  /* ---------- 로그인 상태 유지 (새로고침해도 로그아웃되지 않도록) ---------- */
  var SESSION_KEY = 'sabujak_session_id';
  function saveSession(id) { try { localStorage.setItem(SESSION_KEY, id); } catch (e) {} }
  function clearSession() { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} }
  function readSession() { try { return localStorage.getItem(SESSION_KEY); } catch (e) { return null; } }
  async function fetchProfileById(id) {
    var res = await sb.from('profiles').select(PROFILE_COLS).eq('id', id).maybeSingle();
    if (res.error || !res.data) return null;
    return res.data;
  }

  function normalizeUser(row) {
    return {
      id: row.id, name: row.name, hood: row.hood,
      stamps: row.stamps, stampTotal: row.stamp_total,
      walks: row.walks, distKm: Number(row.dist_km), timeMin: row.time_min
    };
  }
  async function idExists(id) {
    var res = await sb.from('profiles').select('id').eq('id', id).maybeSingle();
    if (res.error) return null;
    return !!res.data;
  }
  async function loginUser(id, pw) {
    var res = await sb.rpc('login_user', { p_id: id, p_pw: pw });
    if (res.error) return { error: res.error };
    return { user: (res.data && res.data[0]) || null };
  }
  async function signupUser(user) {
    var res = await sb.rpc('signup_user', {
      p_id: user.id, p_pw: user.pw, p_name: user.name, p_birth: user.birth,
      p_phone: user.phone, p_address: user.address, p_hood: user.hood
    });
    if (res.error) return { error: res.error };
    return { user: (res.data && res.data[0]) || null };
  }
  async function changePasswordRemote(id, oldPw, newPw) {
    var res = await sb.rpc('change_password', { p_id: id, p_old_pw: oldPw, p_new_pw: newPw });
    return !res.error && !!res.data;
  }
  async function fetchRankingUsers() {
    var res = await sb.from('profiles').select(PROFILE_COLS).order('stamps', { ascending: false });
    return res.error ? [] : res.data;
  }
  async function fetchWalkRecords(userId) {
    var res = await sb.from('walk_records').select('course_name,dist_km,duration_min,walked_on')
      .eq('user_id', userId).order('walked_on', { ascending: false }).order('id', { ascending: false });
    return res.error ? [] : res.data;
  }
  async function fetchCourseReviews(courseId) {
    var res = await sb.from('course_reviews').select('user_name,rating,body,created_at')
      .eq('course_id', courseId).order('created_at', { ascending: false });
    return res.error ? [] : res.data;
  }
  async function fetchAllReviewRatings() {
    var res = await sb.from('course_reviews').select('course_id,rating');
    return res.error ? [] : res.data;
  }
  async function completeWalkRemote(userId, courseId, courseName, distKm, durationMin, rating, reviewText) {
    var res = await sb.rpc('complete_walk', {
      p_user_id: userId, p_course_id: courseId, p_course_name: courseName,
      p_dist_km: distKm, p_duration_min: durationMin, p_rating: rating, p_review: reviewText || null
    });
    return res.error ? null : (res.data && res.data[0]) || null;
  }

  // 코스 데이터: Supabase courses 테이블(전국도시공원정보표준데이터 + 전국보행자우선도로표준데이터)에서
  // 로그인 시 현재 위치 기준으로 가까운 순으로 불러와 채워집니다. (fetchNearbyCourses 참고)
  var courses = [];

  function courseTypeMeta(type) {
    return type === 'park'
      ? { typeLabel: '공원', tagClass: 'park', color: '#2F9E44' }
      : { typeLabel: '골목길', tagClass: 'alley', color: '#8B6FE8' };
  }
  function estimateWalk(row) {
    if (row.type === 'alley' && row.length_m) {
      var lengthM = Number(row.length_m);
      var distKm = Math.round((lengthM / 1000) * 10) / 10 || 0.1;
      var timeMin = Math.max(5, Math.round(lengthM / 67)); // 보행속도 약 4km/h
      return { dist: distKm, time: timeMin };
    }
    if (row.type === 'park' && row.area_sqm) {
      var r = Math.sqrt(Number(row.area_sqm) / Math.PI);
      var loopKm = Math.round(((2 * Math.PI * r) / 1000) * 10) / 10;
      var distKm2 = Math.max(0.3, loopKm);
      var timeMin2 = Math.max(10, Math.round((distKm2 * 1000) / 67));
      return { dist: distKm2, time: timeMin2 };
    }
    return { dist: 0.5, time: 15 };
  }
  function difficultyFor(distKm) {
    if (distKm < 1) return '하';
    if (distKm < 2.5) return '중';
    return '중상';
  }
  function synthParkPath(lat, lng, areaSqm) {
    var r = areaSqm ? Math.sqrt(Number(areaSqm) / Math.PI) : 80; // 원형 공원 가정, 단위: m
    var pts = [], n = 10;
    for (var i = 0; i <= n; i++) {
      var ang = (i / n) * Math.PI * 2;
      var dLat = (r * Math.cos(ang)) / 111320;
      var dLng = (r * Math.sin(ang)) / (111320 * Math.cos(lat * Math.PI / 180));
      pts.push({ lat: lat + dLat, lng: lng + dLng });
    }
    return pts;
  }
  function toCourseModel(row) {
    var meta = courseTypeMeta(row.type);
    var est = estimateWalk(row);
    var lat = Number(row.lat), lng = Number(row.lng);
    var path = (row.path && row.path.length) ? row.path : synthParkPath(lat, lng, row.area_sqm);
    return {
      id: row.id, type: row.type, typeLabel: meta.typeLabel, tagClass: meta.tagClass, color: meta.color,
      name: row.name, desc: row.address || (row.type === 'park' ? '동네 공원 산책로' : '보행자 우선 도로'),
      time: est.time, dist: est.dist, diff: difficultyFor(est.dist), liked: false,
      path: path, lat: lat, lng: lng
    };
  }
  async function fetchNearbyCourses(lat, lng) {
    var dLat = 0.05, dLng = 0.065; // 대략 5~7km 범위 박스로 1차 조회 후 정확한 거리로 재정렬
    var res = await sb.from('courses').select('*')
      .gte('lat', lat - dLat).lte('lat', lat + dLat)
      .gte('lng', lng - dLng).lte('lng', lng + dLng)
      .limit(600);
    if (res.error || !res.data) return [];
    var withDist = res.data.map(function (row) {
      return { row: row, d: haversineKm(lat, lng, Number(row.lat), Number(row.lng)) };
    });
    withDist.sort(function (a, b) { return a.d - b.d; });
    return withDist.map(function (x) { return toCourseModel(x.row); });
  }

  var state = { tab: 'home', typeFilter: 'all', timeFilter: 'all', selected: null, myHood: '성수1가동', currentUser: null, locationAvailable: true, records: [], myLat: null, myLng: null };
  var courseStats = {}; // { courseId: { avg, count } }

  function formatMinutes(min) {
    var h = Math.floor(min / 60), m = Math.round(min % 60);
    return h + ':' + String(m).padStart(2, '0');
  }

  var $ = function (id) { return document.getElementById(id); };
  var qsa = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ---------- 거리 계산 (실시간 트래킹용) ---------- */
  function haversineKm(lat1, lon1, lat2, lon2) {
    var R = 6371, toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad, dLon = (lon2 - lon1) * toRad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  /* ---------- 실제 위치 + 카카오 로컬 API 역지오코딩 ---------- */
  /* ---------- Tmap 보행자 경로 API (실제 도보 경로) ---------- */
  var TMAP_APP_KEY = 'lTYUVDi3tMD54txnwb1K819mA3Bzv0TtCqAjgv90';
  async function fetchTmapWalk(fromLat, fromLng, toLat, toLng) {
    try {
      var res = await fetch('https://apis.openapi.sk.com/tmap/routes/pedestrian?version=1', {
        method: 'POST',
        headers: { appKey: TMAP_APP_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          startX: String(fromLng), startY: String(fromLat),
          endX: String(toLng), endY: String(toLat),
          startName: '출발', endName: '도착',
          reqCoordType: 'WGS84GEO', resCoordType: 'WGS84GEO', searchOption: '0'
        })
      });
      if (!res.ok) return null;
      var json = await res.json();
      var feats = json.features || [];
      var path = [], totalDist = 0, totalTime = 0;
      feats.forEach(function (f) {
        if (f.properties && f.properties.pointType === 'SP' && f.properties.totalDistance) {
          totalDist = f.properties.totalDistance; totalTime = f.properties.totalTime;
        }
        if (f.geometry && f.geometry.type === 'LineString') {
          f.geometry.coordinates.forEach(function (c) { path.push({ lat: c[1], lng: c[0] }); });
        }
      });
      if (path.length === 0) return null;
      return { path: path, distM: totalDist, timeS: totalTime };
    } catch (e) { return null; }
  }
  // 공원: 현재 위치 -> 공원까지 실제 도보 경로. 도로: 현재 위치 -> 도로 시작점 -> 도로 끝점을 이어서
  // 그 보행자우선도로 구간까지 포함한 실제 경로를 만듭니다.
  async function buildRealPath(course) {
    if (state.myLat == null) return null;
    if (course.type === 'park') {
      var r = await fetchTmapWalk(state.myLat, state.myLng, course.lat, course.lng);
      if (!r) return null;
      return { path: r.path, dist: Math.round((r.distM / 1000) * 10) / 10 || 0.1, time: Math.max(1, Math.round(r.timeS / 60)) };
    }
    var startPt = course.path[0], endPt = course.path[course.path.length - 1];
    var r1 = await fetchTmapWalk(state.myLat, state.myLng, startPt.lat, startPt.lng);
    var r2 = await fetchTmapWalk(startPt.lat, startPt.lng, endPt.lat, endPt.lng);
    if (!r1 || !r2) return null;
    return {
      path: r1.path.concat(r2.path),
      dist: Math.round(((r1.distM + r2.distM) / 1000) * 10) / 10 || 0.1,
      time: Math.max(1, Math.round((r1.timeS + r2.timeS) / 60))
    };
  }

  var geocoder = null;
  function resolveNeighborhood(lat, lng, onDone) {
    if (!geocoder) { onDone(null); return; }
    geocoder.coord2RegionCode(lng, lat, function (result, status) {
      if (status === kakao.maps.services.Status.OK) {
        var region = result.filter(function (r) { return r.region_type === 'H'; })[0] || result[0];
        onDone(region ? region.address_name : null, region);
      } else {
        onDone(null);
      }
    });
  }
  function locateMe(onOk, onFail) {
    if (!('geolocation' in navigator)) { onFail('unsupported'); return; }
    navigator.geolocation.getCurrentPosition(function (pos) {
      var lat = pos.coords.latitude, lng = pos.coords.longitude;
      resolveNeighborhood(lat, lng, function (fullName, region) {
        if (!fullName) { onFail('geocode'); return; }
        var shortName = fullName.split(' ').pop();
        onOk({ lat: lat, lng: lng, full: fullName, short: shortName });
      });
    }, function (err) {
      onFail(err && err.code === 1 ? 'denied' : 'error');
    }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
  }

  /* ---------- 생년월일 스크롤 휠 피커 ---------- */
  var wheelState = { year: null, month: null, day: null };
  function daysInMonth(year, month) { return new Date(year, month, 0).getDate(); }
  function buildWheelColumn(el, values, formatter, onPick) {
    el.tabIndex = -1;
    el.innerHTML = values.map(function (v) { return '<div class="opt" data-v="' + v + '">' + formatter(v) + '</div>'; }).join('');
    function syncSelected() {
      var rect = el.getBoundingClientRect();
      var centerY = rect.top + rect.height / 2;
      var opts = qsa('.opt', el);
      var closest = null, closestDist = Infinity;
      opts.forEach(function (o) {
        var r = o.getBoundingClientRect();
        var d = Math.abs((r.top + r.bottom) / 2 - centerY);
        if (d < closestDist) { closestDist = d; closest = o; }
      });
      if (closest) {
        opts.forEach(function (o) { o.classList.toggle('selected', o === closest); });
        onPick(parseInt(closest.getAttribute('data-v'), 10));
      }
    }
    var scrollTimer = null;
    el.addEventListener('scroll', function () {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(syncSelected, 90);
    });
    el.addEventListener('click', function (e) {
      var opt = e.target.closest ? e.target.closest('.opt') : null;
      if (opt) opt.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    return syncSelected;
  }
  function applyWheelScroll() {
    [['wheelYear', 'year'], ['wheelMonth', 'month'], ['wheelDay', 'day']].forEach(function (pair) {
      var el = $(pair[0]);
      var opts = qsa('.opt', el);
      var idx = 0;
      opts.forEach(function (o, i) { if (parseInt(o.getAttribute('data-v'), 10) === wheelState[pair[1]]) idx = i; });
      el.scrollTop = idx * 36;
      opts.forEach(function (o, i) { o.classList.toggle('selected', i === idx); });
    });
  }
  function initWheelPicker() {
    var now = new Date();
    var years = []; for (var y = now.getFullYear(); y >= 1940; y--) years.push(y);
    var months = []; for (var m = 1; m <= 12; m++) months.push(m);

    wheelState.year = 2001; wheelState.month = 1; wheelState.day = 1;

    buildWheelColumn($('wheelYear'), years, function (v) { return v + '년'; }, function (v) { wheelState.year = v; refreshDayColumn(); });
    buildWheelColumn($('wheelMonth'), months, function (v) { return v + '월'; }, function (v) { wheelState.month = v; refreshDayColumn(); });
    function refreshDayColumn() {
      var dCount = daysInMonth(wheelState.year, wheelState.month);
      var days = []; for (var d = 1; d <= dCount; d++) days.push(d);
      var targetDay = Math.min(wheelState.day || 1, dCount);
      wheelState.day = targetDay;
      buildWheelColumn($('wheelDay'), days, function (v) { return v + '일'; }, function (v) { wheelState.day = v; });
      applyWheelScroll();
    }
    refreshDayColumn();
    applyWheelScroll();
  }
  function getBirthText() {
    return wheelState.year + '.' + String(wheelState.month).padStart(2, '0') + '.' + String(wheelState.day).padStart(2, '0');
  }

  /* ================= 카카오맵 ================= */
  var sheetMap = null, sheetPolyline = null, sheetMarker = null;
  var trackMap = null, trackPolylineBg = null, trackMarker = null;

  function renderSheetMap(course) {
    var container = $('sheetMapEl');
    container.innerHTML = '';
    var path = course.path.map(function (p) { return new kakao.maps.LatLng(p.lat, p.lng); });
    sheetMap = new kakao.maps.Map(container, { center: path[0], level: 4 });
    sheetMap.addControl(new kakao.maps.ZoomControl(), kakao.maps.ControlPosition.RIGHT);

    sheetPolyline = new kakao.maps.Polyline({
      path: path, strokeWeight: 5, strokeColor: course.color, strokeOpacity: 0.9, strokeStyle: 'solid'
    });
    sheetPolyline.setMap(sheetMap);

    sheetMarker = new kakao.maps.Marker({ position: path[path.length - 1], map: sheetMap });

    var bounds = new kakao.maps.LatLngBounds();
    path.forEach(function (p) { bounds.extend(p); });
    sheetMap.setBounds(bounds);
  }

  var myLocOverlay = null;
  function myLocDotHtml() {
    return '<div style="width:16px;height:16px;border-radius:50%;background:#2F9BE0;border:3px solid #fff;box-shadow:0 0 0 4px rgba(47,155,224,.25),0 2px 6px rgba(0,0,0,.35);"></div>';
  }
  function renderTrackMap(course) {
    var container = $('trackMap');
    container.innerHTML = '';
    myLocOverlay = null;
    var path = course.path.map(function (p) { return new kakao.maps.LatLng(p.lat, p.lng); });
    trackMap = new kakao.maps.Map(container, { center: path[0], level: 4 });

    // 추천 경로(계획된 코스) - 안내용 참고선
    trackPolylineBg = new kakao.maps.Polyline({ path: path, strokeWeight: 6, strokeColor: course.color, strokeOpacity: 0.55, strokeStyle: 'shortdash' });
    trackPolylineBg.setMap(trackMap);
    trackMarker = new kakao.maps.Marker({ position: path[path.length - 1], map: trackMap, title: '코스 도착점' });

    var bounds = new kakao.maps.LatLngBounds();
    path.forEach(function (p) { bounds.extend(p); });
    trackMap.setBounds(bounds);
  }
  function updateMyLocation(lat, lng) {
    var pos = new kakao.maps.LatLng(lat, lng);
    if (!myLocOverlay) {
      myLocOverlay = new kakao.maps.CustomOverlay({ content: myLocDotHtml(), position: pos, yAnchor: 0.5, xAnchor: 0.5, zIndex: 10 });
      myLocOverlay.setMap(trackMap);
    } else {
      myLocOverlay.setPosition(pos);
    }
    trackMap.panTo(pos);
  }

  /* ================= 앱 로직 (SDK 로드 완료 후 초기화) ================= */
  function initApp() {
    geocoder = new kakao.maps.services.Geocoder();

    /* ---------- auth tabs ---------- */
    qsa('[data-authtab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        qsa('[data-authtab]').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
        var t = btn.getAttribute('data-authtab');
        $('pane-login').hidden = t !== 'login';
        $('pane-signup').hidden = t !== 'signup';
        if (t === 'signup') requestAnimationFrame(applyWheelScroll);
      });
    });
    $('geoBtn').addEventListener('click', function () {
      var btn = this, original = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '위치 확인 중...';
      locateMe(function (loc) {
        $('addrInput').value = loc.full;
        state.myHood = loc.short;
        btn.disabled = false; btn.innerHTML = original;
        showToast('현재 위치 기준 "' + loc.short + '"으로 인증됐어요', true);
      }, function (reason) {
        btn.disabled = false; btn.innerHTML = original;
        showToast(reason === 'denied' ? '위치 권한이 거부됐어요. 주소를 직접 입력해주세요.' : '위치를 확인할 수 없어요. 주소를 직접 입력해주세요.', false);
      });
    });

    initWheelPicker();

    function renderProfile() {
      var u = state.currentUser;
      if (!u) return;
      var initial = u.name ? u.name.slice(0, 1) : '?';
      $('toMypageBtn').textContent = initial;
      $('pavInitial').textContent = initial;
      $('pnameText').textContent = u.name + ' 님';
    }

    async function loadCourseStats() {
      var rows = await fetchAllReviewRatings();
      var map = {};
      rows.forEach(function (r) {
        if (!map[r.course_id]) map[r.course_id] = { sum: 0, count: 0 };
        map[r.course_id].sum += r.rating; map[r.course_id].count += 1;
      });
      var stats = {};
      Object.keys(map).forEach(function (cid) { stats[cid] = { avg: map[cid].sum / map[cid].count, count: map[cid].count }; });
      courseStats = stats;
    }
    async function loadRecords() {
      state.records = state.currentUser ? await fetchWalkRecords(state.currentUser.id) : [];
    }
    function currentRankMode() {
      var seg = document.querySelector('.seg [data-rank].active');
      return seg ? seg.getAttribute('data-rank') : 'all';
    }

    async function enterApp(user) {
      state.currentUser = user;
      renderProfile();
      $('screen-login').hidden = true;
      $('screen-app').hidden = false;
      await loadCourseStats();
      renderCourses();
      renderRanking('all');
      await loadRecords();
      renderMypage();
      positionIndicator();
      $('locChipText').textContent = '위치 확인 중...';
      locateMe(async function (loc) {
        state.locationAvailable = true;
        state.myHood = loc.short;
        state.myLat = loc.lat; state.myLng = loc.lng;
        $('locChipText').textContent = loc.short + ' · 반경 1.2km';
        courses = await fetchNearbyCourses(loc.lat, loc.lng);
        renderMypage(); renderCourses();
        if (currentRankMode() === 'local') renderRanking('local');
      }, function () {
        state.locationAvailable = false;
        courses = [];
        $('locChipText').textContent = '위치 확인 불가';
        renderCourses();
        $('locErrorBackdrop').hidden = false; $('locErrorModal').hidden = false;
      });
    }
    $('locErrorOk').addEventListener('click', function () { $('locErrorBackdrop').hidden = true; $('locErrorModal').hidden = true; });
    $('locErrorBackdrop').addEventListener('click', function () { $('locErrorBackdrop').hidden = true; $('locErrorModal').hidden = true; });

    function showFieldMsg(el, msg, isError) {
      el.hidden = !msg;
      el.textContent = msg || '';
      el.className = 'field-msg' + (isError ? ' error' : ' ok');
    }

    /* ---------- 로그인 ---------- */
    $('loginBtn').addEventListener('click', async function () {
      var id = $('loginId').value.trim();
      var pw = $('loginPw').value;
      if (!id || !pw) { showFieldMsg($('loginError'), '아이디와 비밀번호를 모두 입력해주세요.', true); return; }
      var btn = this; btn.disabled = true;
      var result = await loginUser(id, pw);
      btn.disabled = false;
      if (result.error) { showFieldMsg($('loginError'), '로그인에 실패했어요. 잠시 후 다시 시도해주세요.', true); return; }
      if (!result.user) {
        var exists = await idExists(id);
        showFieldMsg($('loginError'), exists ? '아이디 또는 비밀번호가 올바르지 않아요.' : '존재하지 않는 아이디예요.', true);
        return;
      }
      showFieldMsg($('loginError'), '', false);
      saveSession(result.user.id);
      enterApp(normalizeUser(result.user));
    });

    /* ---------- 아이디 중복 체크 (입력 중 실시간) ---------- */
    $('suId').addEventListener('blur', async function () {
      var id = $('suId').value.trim();
      if (!id) { showFieldMsg($('idCheckMsg'), '', false); return; }
      var exists = await idExists(id);
      if (exists === null) { showFieldMsg($('idCheckMsg'), '', false); return; }
      showFieldMsg($('idCheckMsg'), exists ? '이미 사용 중인 아이디예요.' : '사용 가능한 아이디예요.', exists);
    });

    /* ---------- 회원가입 ---------- */
    $('signupBtn').addEventListener('click', async function () {
      var name = $('suName').value.trim();
      var phone = $('suPhone').value.trim();
      var id = $('suId').value.trim();
      var pw = $('suPw').value;
      var address = $('addrInput').value.trim();

      if (!name || !phone || !id || !pw) { showFieldMsg($('signupError'), '이름·전화번호·아이디·비밀번호를 모두 입력해주세요.', true); return; }

      var btn = this; btn.disabled = true;
      var exists = await idExists(id);
      if (exists) {
        btn.disabled = false;
        showFieldMsg($('signupError'), '이미 사용 중인 아이디예요. 다른 아이디를 입력해주세요.', true);
        showFieldMsg($('idCheckMsg'), '이미 사용 중인 아이디예요.', true);
        return;
      }

      var hood = address ? address.split(' ').pop() : null;
      var user = { name: name, birth: getBirthText(), phone: phone, id: id, pw: pw, address: address || '', hood: hood };
      var result = await signupUser(user);
      btn.disabled = false;
      if (result.error) {
        var dup = (result.error.message || '').indexOf('duplicate_id') > -1;
        showFieldMsg($('signupError'), dup ? '이미 사용 중인 아이디예요.' : '회원가입에 실패했어요. 잠시 후 다시 시도해주세요.', true);
        return;
      }
      showFieldMsg($('signupError'), '', false);
      showToast('회원가입이 완료됐어요. 환영해요, ' + name + '님!', true);
      saveSession(result.user.id);
      enterApp(normalizeUser(result.user));
    });

    $('toMypageBtn').addEventListener('click', function () { switchTab('mypage'); });
    $('logoutBtn').addEventListener('click', function () {
      clearSession();
      state.currentUser = null;
      state.records = [];
      $('screen-app').hidden = true;
      $('screen-login').hidden = false;
      $('loginId').value = ''; $('loginPw').value = '';
      showFieldMsg($('loginError'), '', false);
      qsa('[data-authtab]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-authtab') === 'login'); });
      $('pane-login').hidden = false; $('pane-signup').hidden = true;
    });

    /* ---------- 비밀번호 변경 ---------- */
    $('changePwBtn').addEventListener('click', function () {
      $('pwCurrent').value = ''; $('pwNew').value = ''; $('pwNewConfirm').value = '';
      showFieldMsg($('pwError'), '', false);
      $('pwBackdrop').hidden = false; $('pwModal').hidden = false;
    });
    function closePwModal() { $('pwBackdrop').hidden = true; $('pwModal').hidden = true; }
    $('pwCancel').addEventListener('click', closePwModal);
    $('pwBackdrop').addEventListener('click', closePwModal);
    $('pwSave').addEventListener('click', async function () {
      var cur = $('pwCurrent').value, next = $('pwNew').value, confirm = $('pwNewConfirm').value;
      if (!state.currentUser) return;
      if (!next || next.length < 4) { showFieldMsg($('pwError'), '새 비밀번호는 4자 이상으로 입력해주세요.', true); return; }
      if (next !== confirm) { showFieldMsg($('pwError'), '새 비밀번호가 서로 일치하지 않아요.', true); return; }
      var btn = this; btn.disabled = true;
      var ok = await changePasswordRemote(state.currentUser.id, cur, next);
      btn.disabled = false;
      if (!ok) { showFieldMsg($('pwError'), '현재 비밀번호가 올바르지 않아요.', true); return; }
      closePwModal();
      showToast('비밀번호가 변경됐어요.', true);
    });

    /* ---------- tabs ---------- */
    function positionIndicator() {
      var active = document.querySelector('.tabbar button.active');
      if (!active) return;
      $('tabIndicator').style.left = (active.offsetLeft + active.offsetWidth / 2 - 18) + 'px';
    }
    function switchTab(name) {
      state.tab = name;
      ['home', 'ranking', 'wishlist', 'mypage'].forEach(function (t) { $('tab-' + t).hidden = t !== name; });
      if (name === 'wishlist') renderWishlist();
      qsa('.tabbar button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === name); });
      positionIndicator();
    }
    qsa('#tabbar button[data-tab]').forEach(function (b) { b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); }); });
    window.addEventListener('resize', positionIndicator);

    /* ---------- home filters + list ---------- */
    qsa('#typeChips .chip').forEach(function (b) {
      b.addEventListener('click', function () {
        qsa('#typeChips .chip').forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active'); state.typeFilter = b.getAttribute('data-type'); renderCourses();
      });
    });
    qsa('#timeChips .chip').forEach(function (b) {
      b.addEventListener('click', function () {
        qsa('#timeChips .chip').forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active'); state.timeFilter = b.getAttribute('data-time'); renderCourses();
      });
    });

    function courseCardHTML(c, i) {
      var stat = courseStats[c.id];
      return '' +
        '<div class="course-card" style="animation-delay:' + (i * 70) + 'ms" data-id="' + c.id + '">' +
        '<div class="ctop">' +
        '<div class="tagrow"><span class="tag ' + c.tagClass + '">' + c.typeLabel + '</span><span class="tag diff">난이도 ' + c.diff + '</span></div>' +
        '<button class="heart-btn' + (c.liked ? ' liked' : '') + '" data-heart="' + c.id + '"><svg viewBox="0 0 24 24" stroke-width="2"><path d="M12 21s-7.5-4.8-10-9.5C0.3 7.8 3 4 7 4c2.2 0 3.8 1.2 5 3 1.2-1.8 2.8-3 5-3 4 0 6.7 3.8 5 7.5-2.5 4.7-10 9.5-10 9.5z"/></svg></button>' +
        '</div>' +
        '<h3 class="course-name">' + c.name + '</h3>' +
        '<p class="course-desc">' + c.desc + '</p>' +
        '<div class="cinfo"><span>' + c.dist + 'km</span><span class="dot">·</span><span>약 ' + c.time + '분</span><span class="dot">·</span>' +
        (stat && stat.count > 0
          ? '<span class="rating">' + starSvg() + stat.avg.toFixed(1) + '<span class="rcount">(' + stat.count + ')</span></span>'
          : '<span class="rcount">아직 리뷰 없음</span>') +
        '</div>' +
        '</div>';
    }
    function wireCourseCards(container) {
      qsa('.course-card', container).forEach(function (card) { card.addEventListener('click', function () { openSheet(card.getAttribute('data-id')); }); });
      qsa('[data-heart]', container).forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          toggleLike(btn.getAttribute('data-heart'));
        });
      });
    }
    function toggleLike(id) {
      var c = courses.filter(function (x) { return x.id === id; })[0];
      c.liked = !c.liked;
      renderCourses();
      renderWishlist();
      if (c.liked) {
        showToast('찜 목록에 추가했어요', true, { label: '찜 목록으로 이동', onClick: function () { switchTab('wishlist'); } });
      } else {
        showToast('찜 목록에서 제거했어요', true);
      }
    }
    function renderCourses() {
      if (!state.locationAvailable) {
        $('courseList').innerHTML = '<p style="text-align:center;color:var(--ink-faint);font-size:12.5px;padding:30px 0;">위치 정보를 인식할 수 없어 경로를 추천할 수 없습니다.</p>';
        return;
      }
      var list = courses.filter(function (c) {
        var okType = state.typeFilter === 'all' || c.type === state.typeFilter;
        var okTime = state.timeFilter === 'all' || c.time <= parseInt(state.timeFilter, 10);
        return okType && okTime;
      });
      $('courseList').innerHTML = list.map(courseCardHTML).join('') || '<p style="text-align:center;color:var(--ink-faint);font-size:12.5px;padding:30px 0;">조건에 맞는 코스가 없어요</p>';
      wireCourseCards($('courseList'));
    }
    function renderWishlist() {
      var list = courses.filter(function (c) { return c.liked; });
      $('wishlistList').innerHTML = list.map(courseCardHTML).join('') || '<p style="text-align:center;color:var(--ink-faint);font-size:12.5px;padding:30px 0;">아직 찜한 코스가 없어요. 하트를 눌러 담아보세요.</p>';
      wireCourseCards($('wishlistList'));
    }

    /* ---------- ranking (Supabase profiles 전체) ---------- */
    qsa('.seg [data-rank]').forEach(function (b) {
      b.addEventListener('click', function () {
        qsa('.seg [data-rank]').forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active'); renderRanking(b.getAttribute('data-rank'));
      });
    });
    var avColors = ['#2F9E44', '#2F9BE0', '#8B6FE8', '#FF922B', '#F5B301'];
    async function renderRanking(mode) {
      var users = await fetchRankingUsers();
      var myHood = (state.currentUser && state.currentUser.hood) || state.myHood;
      var src = users.map(function (u) {
        var isMe = !!(state.currentUser && u.id === state.currentUser.id);
        return { name: u.name + (isMe ? ' 님(나)' : ' 님'), stamps: u.stamps || 0, hood: u.hood, me: isMe };
      });
      if (mode === 'local') src = src.filter(function (r) { return r.hood && r.hood === myHood; });
      src.sort(function (a, b) { return b.stamps - a.stamps; });
      var maxS = src[0] ? src[0].stamps : 1;
      var rank = 0, prevStamps = null;
      var html = src.map(function (r, idx) {
        if (r.stamps !== prevStamps) { rank++; prevStamps = r.stamps; } // 동점이면 같은 순위, 다음 순위는 건너뛰지 않음
        var cls = rank === 1 ? 'top1' : rank === 2 ? 'top2' : rank === 3 ? 'top3' : '';
        return '' +
          '<div class="rank-row' + (r.me ? ' me' : '') + '" style="animation-delay:' + (idx * 60) + 'ms">' +
          '<div class="rank-num ' + cls + '">' + rank + '</div>' +
          '<div class="rank-av" style="background:' + avColors[idx % avColors.length] + '">' + r.name.slice(0, 1) + '</div>' +
          '<div class="rank-body"><div class="rank-name">' + r.name + '</div><div class="rank-bar-wrap"><div class="rank-bar" data-w="' + (r.stamps / maxS * 100) + '"></div></div></div>' +
          '<div class="rank-stamp">' + medalSvg() + r.stamps + '</div>' +
          '</div>';
      }).join('') || '<p style="text-align:center;color:var(--ink-faint);font-size:12.5px;padding:30px 0;">' + (mode === 'local' ? myHood + '에는 아직 랭킹 데이터가 없어요' : '아직 가입한 회원이 없어요') + '</p>';
      $('rankList').innerHTML = html;
      requestAnimationFrame(function () { qsa('#rankList .rank-bar').forEach(function (bar) { bar.style.width = bar.getAttribute('data-w') + '%'; }); });
    }

    /* ---------- mypage ---------- */
    function renderMypage() {
      var u = state.currentUser;
      if (!u) return;
      $('pbadgeHood').textContent = u.hood || state.myHood;
      var hasWalks = u.walks > 0;
      $('statRow').hidden = !hasWalks;
      $('statWalks').textContent = u.walks;
      $('statDist').textContent = u.distKm.toFixed(1);
      $('statTime').textContent = formatMinutes(u.timeMin);
      $('stampCountLbl').textContent = u.stamps + '개';
      var html = '';
      // 상한 없이 모은 만큼 다 보여주고, 다음 한 줄은 빈 칸으로 살짝 예고해줘요.
      var totalCells = Math.max(6, Math.ceil((u.stamps + 1) / 6) * 6);
      for (var i = 0; i < totalCells; i++) html += '<div class="stamp' + (i < u.stamps ? ' filled' : '') + '" style="animation-delay:' + (i * 35) + 'ms">' + medalSvg() + '</div>';
      $('stampGrid').innerHTML = html;
      $('recordList').innerHTML = state.records.map(function (r) {
        var parts = String(r.walked_on).split('-');
        var day = parts[2], month = parseInt(parts[1], 10) + '월';
        return '<div class="record-row"><div class="record-date"><div class="d">' + day + '</div><div class="m">' + month + '</div></div>' +
          '<div class="record-mid"><div class="n">' + r.course_name + '</div><div class="s">' + Number(r.dist_km) + 'km · ' + r.duration_min + '분</div></div></div>';
      }).join('') || '<p style="text-align:center;color:var(--ink-faint);font-size:12.5px;padding:20px 0;">아직 완주한 산책이 없어요. 첫 코스를 걸어보세요!</p>';
    }

    /* ---------- course sheet (실제 카카오맵 + Supabase 리뷰) ---------- */
    async function openSheet(id) {
      var c = courses.filter(function (x) { return x.id === id; })[0];
      state.selected = c;
      $('sheetBody').innerHTML = '' +
        '<h3 style="font-size:18px;margin:14px 0 2px;">' + c.name + '</h3>' +
        '<p style="font-size:12.5px;color:var(--ink-soft);margin:0 0 12px;">' + c.desc + '</p>' +
        '<div class="map-embed"><div class="sheet-map" id="sheetMapEl"></div><span class="map-badge" id="sheetMapBadge">예상 경로 · Tmap 실제 경로 불러오는 중</span></div>' +
        '<div class="meta-row">' +
        '<div class="meta-pill"><span class="l">거리</span><span class="v" id="metaDist">' + c.dist + 'km</span></div>' +
        '<div class="meta-pill"><span class="l">예상 시간</span><span class="v" id="metaTime">약 ' + c.time + '분</span></div>' +
        '<div class="meta-pill"><span class="l">난이도</span><span class="v" id="metaDiff">' + c.diff + '</span></div>' +
        '</div>' +
        '<div class="section-title" id="sheetReviewTitle">리뷰</div>' +
        '<div id="sheetReviews"><p style="text-align:center;color:var(--ink-faint);font-size:12.5px;padding:16px 0;">불러오는 중...</p></div>';
      $('sheetBackdrop').hidden = false;
      $('courseSheet').hidden = false;
      renderSheetMap(c);

      // 지도에 그리는 실제 경로만 Tmap 값으로 바꾸고, 거리·예상 시간·난이도는 홈 화면과
      // 똑같이 코스 자체의 값으로 고정해요 (Tmap 값은 "내 위치→코스" 이동 거리라 서로 다른 값이라
      // 화면마다 다르게 보이던 문제가 있었어요).
      if (!c._realPathLoaded) {
        buildRealPath(c).then(function (real) {
          if (state.selected !== c) return; // 그새 다른 코스로 넘어갔으면 무시
          if (real) {
            c.path = real.path;
            c._realPathLoaded = true;
            renderSheetMap(c);
            if ($('sheetMapBadge')) $('sheetMapBadge').textContent = 'Tmap 실제 도보 경로';
          } else if ($('sheetMapBadge')) {
            $('sheetMapBadge').textContent = '예상 경로 (Tmap 응답 없음)';
          }
        });
      } else if ($('sheetMapBadge')) {
        $('sheetMapBadge').textContent = 'Tmap 실제 도보 경로';
      }

      var reviews = await fetchCourseReviews(id);
      if (state.selected !== c) return; // 그새 다른 코스로 넘어갔으면 무시
      var count = reviews.length;
      var avg = count > 0 ? reviews.reduce(function (s, r) { return s + r.rating; }, 0) / count : 0;
      $('sheetReviewTitle').innerHTML = '리뷰' + (count > 0 ? ' <span style="font-weight:400;font-size:12px;color:var(--gold);">' + starSvg() + ' ' + avg.toFixed(1) + ' (' + count + ')</span>' : '');
      $('sheetReviews').innerHTML = reviews.map(function (rv) {
        return '<div class="review-row"><div class="review-top"><span class="review-name">' + rv.user_name + '</span><span class="review-stars">' + Array(rv.rating).fill(starSvg()).join('') + '</span></div><p class="review-text">' + (rv.body || '') + '</p></div>';
      }).join('') || '<p style="text-align:center;color:var(--ink-faint);font-size:12.5px;padding:16px 0;">아직 리뷰가 없어요. 첫 번째로 완주하고 리뷰를 남겨보세요!</p>';
    }
    function closeSheet() { $('sheetBackdrop').hidden = true; $('courseSheet').hidden = true; }
    $('sheetCloseBtn').addEventListener('click', closeSheet);
    $('sheetBackdrop').addEventListener('click', closeSheet);

    $('startBtn').addEventListener('click', function () {
      $('confirmDesc').textContent = '"' + state.selected.name + '" 코스로 실시간 경로 안내를 시작해요.';
      $('confirmBackdrop').hidden = false; $('confirmModal').hidden = false;
    });
    $('confirmNo').addEventListener('click', function () { $('confirmBackdrop').hidden = true; $('confirmModal').hidden = true; });
    $('confirmYes').addEventListener('click', function () {
      $('confirmBackdrop').hidden = true; $('confirmModal').hidden = true;
      closeSheet(); startTracking(state.selected);
    });

    /* ---------- tracking (실제 GPS 실시간 위치 추적) ---------- */
    var watchId = null, walkStart = null, timerInterval = null, totalDist = 0, lastPos = null;
    function startTracking(c) {
      $('trackTitle').textContent = c.name + ' 안내 중';
      $('trackingScreen').hidden = false;
      renderTrackMap(c);
      $('trackTime').textContent = '00:00';
      $('trackDist').innerHTML = '0.00<span style="font-size:11px;">km</span>';
      setRing(0);
      totalDist = 0; lastPos = null; walkStart = Date.now();

      clearInterval(timerInterval);
      timerInterval = setInterval(function () {
        var secs = Math.floor((Date.now() - walkStart) / 1000);
        $('trackTime').textContent = String(Math.floor(secs / 60)).padStart(2, '0') + ':' + String(secs % 60).padStart(2, '0');
      }, 1000);

      if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
      if (!navigator.geolocation) { showToast('이 브라우저는 실시간 위치 추적을 지원하지 않아요.', false); return; }
      watchId = navigator.geolocation.watchPosition(function (pos) {
        var lat = pos.coords.latitude, lng = pos.coords.longitude;
        if (lastPos) totalDist += haversineKm(lastPos.lat, lastPos.lng, lat, lng);
        lastPos = { lat: lat, lng: lng };
        updateMyLocation(lat, lng);
        $('trackDist').innerHTML = totalDist.toFixed(2) + '<span style="font-size:11px;">km</span>';
        setRing(Math.min(1, c.dist > 0 ? totalDist / c.dist : 0));
      }, function () {
        showToast('실시간 위치를 가져올 수 없어요. 위치 권한을 확인해주세요.', false);
      }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 });
    }
    function stopTracking() {
      if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
      watchId = null;
      clearInterval(timerInterval);
    }
    function setRing(p) {
      var c = 163.4;
      $('ringProgress').style.strokeDashoffset = c * (1 - p);
      $('ringPct').textContent = Math.round(p * 100) + '%';
    }
    var ARRIVAL_THRESHOLD_KM = 0.05; // 목적지 반경 50m 이내면 도착으로 인정
    function hasArrived() {
      var c = state.selected;
      if (!c || !c.path || !c.path.length || !lastPos) return false;
      var dest = c.path[c.path.length - 1];
      return haversineKm(lastPos.lat, lastPos.lng, dest.lat, dest.lng) <= ARRIVAL_THRESHOLD_KM;
    }
    $('trackBackBtn').addEventListener('click', function () { stopTracking(); $('trackingScreen').hidden = true; });
    $('finishBtn').addEventListener('click', function () {
      if (!hasArrived()) { showArrivalWarning(); return; }
      stopTracking();
      $('trackingScreen').hidden = true;
      launchCelebrate();
    });

    /* ---------- toast ---------- */
    var toastTimer = null;
    function showToast(msg, ok, action) {
      var t = $('toast');
      t.className = 'toast'; t.hidden = false;
      t.style.background = ok ? 'var(--moss)' : 'var(--danger)';
      t.style.boxShadow = ok ? '0 14px 26px -10px rgba(47,158,68,.6)' : '0 14px 26px -10px rgba(232,72,59,.6)';
      t.innerHTML = (ok ? '<svg viewBox="0 0 24 24"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M12 2 1 21h22z M11 9h2v6h-2z M11 17h2v2h-2z"/></svg>') + '<span>' + msg + '</span>' + (action ? '<button class="toast-action" id="toastActionBtn">' + action.label + '</button>' : '');
      if (action) {
        $('toastActionBtn').addEventListener('click', function () {
          action.onClick();
          clearTimeout(toastTimer);
          t.hidden = true;
        });
      }
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.hidden = true; }, 280); }, action ? 3400 : 2200);
    }
    function showArrivalWarning() {
      var t = $('toast');
      clearTimeout(toastTimer);
      t.className = 'toast blink';
      t.hidden = false;
      t.style.background = 'var(--danger)';
      t.style.boxShadow = '0 14px 26px -10px rgba(232,72,59,.6)';
      t.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2 1 21h22z M11 9h2v6h-2z M11 17h2v2h-2z"/></svg><span>아직 완주하지 않았습니다! 목적지에 도착한 후 눌러주세요.</span>';
      toastTimer = setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.hidden = true; }, 280); }, 2600);
    }

    /* ---------- celebrate ---------- */
    var chosenRating = 5;
    function launchCelebrate() {
      var cel = $('celebrate');
      cel.hidden = false;
      qsa('.confetti', cel).forEach(function (n) { n.remove(); });
      var colors = ['#2F9E44', '#FF922B', '#8B6FE8', '#2F9BE0', '#F5B301'];
      for (var i = 0; i < 26; i++) {
        var s = document.createElement('span');
        s.className = 'confetti';
        s.style.left = (Math.random() * 100) + '%';
        s.style.background = colors[i % colors.length];
        s.style.animationDuration = (1.6 + Math.random() * 1.2) + 's';
        s.style.animationDelay = (Math.random() * 0.4) + 's';
        s.style.borderRadius = Math.random() > .5 ? '50%' : '2px';
        cel.appendChild(s);
      }
      chosenRating = 5; paintStars();
    }
    function paintStars() { qsa('#rateStars button').forEach(function (b) { b.classList.toggle('on', parseInt(b.getAttribute('data-v'), 10) <= chosenRating); }); }
    qsa('#rateStars button').forEach(function (b) { b.addEventListener('click', function () { chosenRating = parseInt(b.getAttribute('data-v'), 10); paintStars(); }); });
    $('celebSubmit').addEventListener('click', async function () {
      $('celebrate').hidden = true;
      var u = state.currentUser;
      if (!u || !state.selected) return;
      var realDistKm = Math.round(totalDist * 10) / 10 || state.selected.dist;
      var mins = walkStart ? Math.max(1, Math.round((Date.now() - walkStart) / 60000)) : Math.round(state.selected.time * 0.9);
      var reviewText = $('celebReviewText').value.trim();
      $('celebReviewText').value = '';

      var result = await completeWalkRemote(u.id, state.selected.id, state.selected.name, realDistKm, mins, chosenRating, reviewText);
      if (result) {
        u.stamps = result.stamps; u.stampTotal = result.stamp_total; u.walks = result.walks;
        u.distKm = Number(result.dist_km); u.timeMin = result.time_min;
      }
      await loadCourseStats();
      await loadRecords();
      renderRanking(currentRankMode());
      renderMypage(); renderCourses(); switchTab('mypage');
      showToast(result ? '산책 기록이 저장됐어요. 오늘도 사부작사부작 :)' : '기록 저장에 실패했어요. 잠시 후 다시 시도해주세요.', !!result);
    });

    renderCourses();

    // 스플래시 화면: 최소 1초는 보여줘서 로고 팝업 애니메이션이 끝까지 보이게 하고,
    // 로그인 세션 복원 여부가 정해진 뒤에 자연스럽게 사라지게 해요.
    var splashStart = Date.now();
    function dismissSplash() {
      var el = $('splash');
      if (!el) return;
      var wait = Math.max(0, 1000 - (Date.now() - splashStart));
      setTimeout(function () {
        el.classList.add('hide');
        setTimeout(function () { el.remove(); }, 450);
      }, wait);
    }

    // 새로고침해도 로그인 상태 유지: 저장된 세션이 있으면 로그인 화면 없이 바로 복원
    var savedSessionId = readSession();
    if (savedSessionId) {
      fetchProfileById(savedSessionId).then(function (row) {
        if (row) { enterApp(normalizeUser(row)); }
        else { clearSession(); }
        dismissSplash();
      });
    } else {
      dismissSplash();
    }
  }

  kakao.maps.load(initApp);
})();
