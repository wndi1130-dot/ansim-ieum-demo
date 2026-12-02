/** 집 모형(그림 2)의 순수 모델: 집 구조 네 가지, 방·문·가구 자리, 천장 60GHz 레이더 설치와 바닥 관측 칸.
 *  cm 단위, x/y 바닥, z 위. 화면(DOM)·시계·서버에 기대지 않아 빌드(tools/house_build.mjs)와 화면(components/house.js)이 같이 쓴다.
 *  바탕: 2026-10-15 멘토링 발표 그림(집 구조별 레이더 설치). 시연 웹 자료는 집마다 머문 곳(침실·거실·부엌)을 늘 레이더로 본다고
 *  가정하므로, 사람이 머무는 방마다 60GHz 레이더를 두었다(쪽방형·사각 많은 집의 부엌에 하나씩 더함, 방·거실 분리의 24GHz 는 60GHz 로).
 *  방 위치·가구 배치·복도 크기는 그림용 배치다. 욕실 자리는 변기·세면대 앞 빈 바닥으로 옮겼다(인형이 가구에 묻히지 않게). */
export function createModel() {
  const rules = {height: 240, grid: 10, theta: 120, personHeight: 100, wallHeight: 210, tilt: 25, range60: 600};
  rules.ceilingRadius = (rules.height - rules.personHeight) * Math.tan(Math.PI / 3);
  rules.ceilingLimit = rules.ceilingRadius * 2;
  const room = (id, name, x, y, w, d, kind = 'living') => ({id, name, x, y, w, d, kind});
  const door = (id, name, a, b, x, y, axis, width = 80, sensed = false) => ({id, name, rooms: [a, b], x, y, axis, width, sensed});
  const raw = [
    {name: '작은 집', rooms: [room('living', '방', 0, 0, 300, 360), room('bath', '욕실', 300, 0, 120, 150, 'bath'), room('entry', '현관', 300, 150, 120, 210, 'entry')],
      radarRooms: ['living'], doors: [door('bath-door', '욕실 문', 'living', 'bath', 300, 75, 'y', 70, true), door('entry-door', '현관 문', 'living', 'entry', 300, 270, 'y', 80, true)],
      places: {bed: ['living', 90, 230], kitchen: ['living', 255, 85], seat: ['living', 100, 295], table: ['living', 235, 250], bath: ['bath', 366, 122], entry: ['entry', 365, 280]}},
    {name: '원룸', rooms: [room('living', '방·부엌', 0, 0, 420, 500), room('bath', '욕실', 420, 0, 160, 200, 'bath'), room('entry', '현관', 420, 200, 160, 180, 'entry')],
      radarRooms: ['living'], doors: [door('bath-door', '욕실 문', 'living', 'bath', 420, 110, 'y', 80, true), door('entry-door', '현관 문', 'living', 'entry', 420, 300, 'y', 80, true)],
      places: {bed: ['living', 110, 265], kitchen: ['living', 325, 120], seat: ['living', 125, 385], table: ['living', 310, 355], bath: ['bath', 508, 150], entry: ['entry', 505, 300]}},
    {name: '방 나뉨', rooms: [room('living', '거실·부엌', 0, 0, 400, 450), room('bedroom', '침실', 400, 0, 320, 360), room('bath', '욕실', 400, 360, 160, 210, 'bath'), room('entry', '현관', 240, 450, 160, 120, 'entry')],
      radarRooms: ['living', 'bedroom'], doors: [door('bed-door', '침실 문', 'living', 'bedroom', 400, 250, 'y'), door('bath-door', '욕실 문', 'living', 'bath', 400, 410, 'y', 70, true), door('entry-door', '현관 문', 'living', 'entry', 320, 450, 'x', 80, true)],
      places: {bed: ['bedroom', 505, 245], kitchen: ['living', 310, 110], seat: ['living', 110, 320], table: ['living', 280, 315], bath: ['bath', 488, 515], entry: ['entry', 320, 515]}},
    {name: '사각 있음', rooms: [room('living', '거실', 0, 0, 380, 420), room('bedroom', '안방', 380, 0, 340, 380), room('small', '작은방', 720, 0, 280, 300), room('kitchen', '부엌', 0, 420, 260, 300), room('hall', '복도', 380, 380, 450, 160, 'hall'), room('hall-end', '복도 끝', 260, 420, 120, 300, 'hall'), room('hall-turn', '꺾인 복도', 720, 300, 110, 80, 'hall'), room('bath', '욕실', 830, 300, 170, 200, 'bath'), room('entry', '현관', 380, 540, 170, 180, 'entry')],
      radarRooms: ['living', 'bedroom', 'kitchen'], doors: [door('bed-door', '안방 문', 'bedroom', 'hall', 545, 380, 'x'), door('living-door', '거실 문', 'living', 'hall', 380, 405, 'y', 30), door('kitchen-open', '부엌 통로', 'living', 'kitchen', 130, 420, 'x', 110), door('hall-open', '복도 통로', 'kitchen', 'hall-end', 260, 575, 'y', 110), door('hall-link', '복도 연결', 'hall-end', 'hall', 380, 475, 'y', 90), door('small-door', '작은방 문', 'small', 'hall-turn', 775, 300, 'x'), door('hall-turn-link', '복도 꺾임', 'hall', 'hall-turn', 775, 380, 'x'), door('bath-door', '욕실 문', 'hall', 'bath', 830, 455, 'y', 80, true), door('entry-door', '현관 문', 'hall', 'entry', 465, 540, 'x', 80, true)],
      places: {bed: ['bedroom', 490, 245], kitchen: ['kitchen', 185, 515], seat: ['living', 120, 315], table: ['living', 285, 290], bath: ['bath', 923, 448], entry: ['entry', 465, 635]}}
  ];
  const within = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.d;
  const angleDelta = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  function chooseInstallation(r) {
    const longSide = Math.max(r.w, r.d), ceiling = longSide <= rules.ceilingLimit;
    return {mode: ceiling ? '천장형' : '모서리형', position: ceiling ? [r.x + r.w / 2, r.y + r.d / 2, rules.height] : [r.x + 8, r.y + 8, rules.wallHeight],
      yaw: Math.atan2(r.d, r.w), pitch: ceiling ? 90 : rules.tilt, halfAngle: 60, range: ceiling ? rules.ceilingRadius : rules.range60};
  }
  function sees(sensor, x, y, r) {
    if (!within(r, x, y)) return false; // 벽을 넘지 못한다. 같은 방만 센다.
    const dx = x - sensor.position[0], dy = y - sensor.position[1], distance = Math.hypot(dx, dy);
    if (sensor.mode === '천장형') return distance <= sensor.range;
    if (x < r.x + 50 || y < r.y + 50) return false; // 모서리형의 두 설치 벽 아래 50cm 띠는 사각
    return distance <= sensor.range && Math.abs(angleDelta(Math.atan2(dy, dx), sensor.yaw)) <= sensor.halfAngle * Math.PI / 180;
  }
  const layouts = raw.map((l, index) => {
    const sensors = l.radarRooms.map((id, i) => ({id: `radar-${i}`, type: '60GHz', room: id, ...chooseInstallation(l.rooms.find(r => r.id === id))}));
    for (const d of l.doors.filter(d => d.sensed)) sensors.push({id: d.id, type: '문 센서', room: d.rooms[1], position: [d.x - (d.axis === 'x' ? d.width / 2 : 0), d.y - (d.axis === 'y' ? d.width / 2 : 0), 190]});
    const cells = [];
    for (const r of l.rooms.filter(r => r.kind !== 'bath' && r.kind !== 'entry')) {
      for (let y = r.y; y < r.y + r.d; y += rules.grid) for (let x = r.x; x < r.x + r.w; x += rules.grid) {
        cells.push({x, y, room: r.id, observed: sensors.some(s => s.room === r.id && s.type !== '문 센서' && sees(s, x + 5, y + 5, r))});
      }
    }
    const places = Object.fromEntries(Object.entries(l.places).map(([name, [roomId, x, y]]) => [name, {name, room: roomId, x, y}]));
    // 침대 자리(그림과 화면이 같이 쓴다): 침대 앞 발치가 bed 자리, 머리는 y 가 작은 쪽
    const bedRoom = l.rooms.find(r => r.id === places.bed.room);
    const bed = {x: places.bed.x - 53, y: Math.max(bedRoom.y + 24, places.bed.y - 205), w: index === 0 ? 94 : 105, d: index === 0 ? 172 : 185};
    return {index, name: l.name, rooms: l.rooms, doors: l.doors, sensors, places, cells, bed,
      radars: sensors.filter(s => s.type !== '문 센서').length,
      bounds: {x: 0, y: 0, w: Math.max(...l.rooms.map(r => r.x + r.w)), d: Math.max(...l.rooms.map(r => r.y + r.d))}};
  });
  // 방을 바꿀 때는 문·통로를 거쳐 간다(너비 우선으로 문을 찾음).
  function route(layout, from, to) {
    if (from.room === to.room) return [from, to];
    const queue = [[from.room, []]], seen = new Set([from.room]);
    let links = [];
    while (queue.length) {
      const [id, path] = queue.shift();
      if (id === to.room) { links = path; break; }
      for (const d of layout.doors) {
        if (!d.rooms.includes(id)) continue;
        const next = d.rooms.find(n => n !== id);
        if (!seen.has(next)) { seen.add(next); queue.push([next, [...path, d]]); }
      }
    }
    const pts = [from];
    let current = from.room;
    const center = r => [r.x + r.w / 2, r.y + r.d / 2];
    for (const d of links) {
      const next = d.rooms.find(n => n !== current);
      const ca = center(layout.rooms.find(r => r.id === current)), cb = center(layout.rooms.find(r => r.id === next));
      const dx = d.axis === 'y' ? Math.sign(cb[0] - ca[0]) * 12 : 0, dy = d.axis === 'x' ? Math.sign(cb[1] - ca[1]) * 12 : 0;
      pts.push({x: d.x - dx, y: d.y - dy, room: current}, {x: d.x + dx, y: d.y + dy, room: next});
      current = next;
    }
    pts.push(to);
    return pts;
  }
  function along(points, t) {
    const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
    let travel = lengths.reduce((a, b) => a + b, 0) * t;
    for (let i = 0; i < lengths.length; i++) {
      if (travel <= lengths[i]) { const u = lengths[i] ? travel / lengths[i] : 1; return {x: points[i].x + (points[i + 1].x - points[i].x) * u, y: points[i].y + (points[i + 1].y - points[i].y) * u}; }
      travel -= lengths[i];
    }
    return points.at(-1);
  }
  const roomAt = (layout, x, y) => layout.rooms.find(r => within(r, x, y)) || null;
  return {rules, layouts, sees, route, along, roomAt};
}

export const model = createModel();
// 시연 자료의 집 형태 → 모형 번호, 머문 곳 글자 → 그 방의 대표 자리
export const LAYOUT_OF = {small_home: 0, single_space: 1, split_rooms: 2, blind_spots: 3};
export const PLACE_OF = {B: 'bed', L: 'seat', K: 'kitchen', T: 'bath', E: 'entry'};
