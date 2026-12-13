export type RouteCoordinate = [number, number];
type MotionFrame = { coordinate: RouteCoordinate; bearing: number; stopIndex: number | null };
type MotionStep = { startTime: number; endTime: number; startDistance: number; endDistance: number; stopIndex: number | null };

const radiansPerDegree = Math.PI / 180;

/** Distances are used only to interpolate the preview, never to report navigation ETA. */
export function createRouteMotion(coordinates: RouteCoordinate[], stops: RouteCoordinate[], legDistances: number[]) {
  const points = coordinates.filter((point, index) => !index || point[0] !== coordinates[index - 1][0] || point[1] !== coordinates[index - 1][1]);
  if (points.length < 2 || stops.length < 2) return null;

  const distances = [0];
  for (let index = 1; index < points.length; index++) {
    const [lng, lat] = points[index];
    const [prevLng, prevLat] = points[index - 1];
    const scale = Math.cos((lat + prevLat) * 0.5 * radiansPerDegree);
    distances.push(distances[index - 1] + Math.hypot((lng - prevLng) * scale, lat - prevLat));
  }
  const totalDistance = distances[distances.length - 1];
  if (totalDistance <= 0 || !Number.isFinite(totalDistance)) return null;

  const totalLegDistance = legDistances.reduce((sum, distance) => sum + distance, 0);
  const stopDistances = [0];
  let previousLegDistance = 0;
  for (let index = 1; index < stops.length - 1; index++) {
    previousLegDistance += legDistances[index - 1] ?? 0;
    const expectedDistance = (totalLegDistance > 0 ? previousLegDistance / totalLegDistance : index / (stops.length - 1)) * totalDistance;
    const lowerBound = stopDistances[index - 1];
    const [stopLng, stopLat] = stops[index];
    const scale = Math.cos(stopLat * radiansPerDegree);
    let closest = { score: Number.POSITIVE_INFINITY, distance: lowerBound };
    for (let segment = 1; segment < points.length; segment++) {
      if (distances[segment] < lowerBound) continue;
      const [startLng, startLat] = points[segment - 1], [endLng, endLat] = points[segment];
      const x = (endLng - startLng) * scale, y = endLat - startLat;
      const a = (stopLng - startLng) * scale, b = stopLat - startLat;
      const length = distances[segment] - distances[segment - 1];
      const minimumRatio = length > 0 ? Math.max(0, (lowerBound - distances[segment - 1]) / length) : 0;
      const projection = x * x + y * y > 0 ? (a * x + b * y) / (x * x + y * y) : 0;
      const ratio = Math.min(1, Math.max(minimumRatio, projection));
      const distance = distances[segment - 1] + ratio * length;
      // A small distance penalty disambiguates revisits and crossings near the same point.
      const score = Math.hypot(a - x * ratio, b - y * ratio) + Math.abs(distance - expectedDistance) * 0.005;
      if (score < closest.score) closest = { score, distance };
    }
    stopDistances.push(closest.distance);
  }
  stopDistances.push(totalDistance);

  const steps: MotionStep[] = [];
  let duration = 0;
  const addStep = (time: number, startDistance: number, endDistance: number, stopIndex: number | null) => {
    steps.push({ startTime: duration, endTime: duration + time, startDistance, endDistance, stopIndex });
    duration += time;
  };
  const legDuration = Math.min(3600, Math.max(1550, 11500 / (stops.length - 1)));
  stopDistances.forEach((distance, index) => {
    if (index && distance > stopDistances[index - 1]) addStep(legDuration, stopDistances[index - 1], distance, null);
    addStep(index === stopDistances.length - 1 ? 1300 : 650, distance, distance, index);
  });

  function frameAt(time: number): MotionFrame {
    const elapsed = Math.max(0, Math.min(duration, time));
    const step = steps.find(item => elapsed < item.endTime) ?? steps[steps.length - 1];
    const fraction = (elapsed - step.startTime) / (step.endTime - step.startTime);
    const distance = step.startDistance + fraction * (step.endDistance - step.startDistance);
    let low = 1, high = distances.length - 1;
    while (low < high) {
      const center = (low + high) >>> 1;
      if (distances[center] < distance) low = center + 1;
      else high = center;
    }
    const from = points[low - 1], to = points[low];
    const ratio = (distance - distances[low - 1]) / (distances[low] - distances[low - 1] || 1);
    const coordinate: RouteCoordinate = [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio];
    const bearing = -Math.atan2(to[1] - from[1], (to[0] - from[0]) * Math.cos(coordinate[1] * radiansPerDegree));
    return { coordinate, bearing, stopIndex: step.stopIndex };
  }

  return { duration, frameAt };
}

export type RouteMotion = NonNullable<ReturnType<typeof createRouteMotion>>;

export function playRouteMotion(motion: RouteMotion, draw: (frame: MotionFrame) => void) {
  let frame: number | null = null;
  let elapsed = 0;
  let previousTime: number | null = null;
  const tick = (now: number) => {
    if (previousTime !== null) elapsed = (elapsed + Math.min(now - previousTime, 100)) % motion.duration;
    previousTime = now;
    draw(motion.frameAt(elapsed));
    frame = window.requestAnimationFrame(tick);
  };
  draw(motion.frameAt(0));
  return (playing: boolean) => {
    if (playing) {
      if (frame === null) frame = window.requestAnimationFrame(tick);
    } else if (frame !== null) {
      window.cancelAnimationFrame(frame);
      frame = null;
      previousTime = null;
    }
  };
}
