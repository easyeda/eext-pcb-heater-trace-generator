import type { Point } from '../types';
import { pcbUnitToMm } from '../units';

/** Read source instead of Polygon.discretize(), which throws in current clients. */
export function regionSourceBounds(source: TPCB_PolygonSourceArray): { left: number; right: number; top: number; bottom: number } {
	const points: Point[] = [];
	const number = (index: number): number => {
		const value = source[index];
		if (typeof value !== 'number' || !Number.isFinite(value))
			throw new Error('heater.error.readKeepoutFailed');
		return value;
	};
	if (source[0] === 'R') {
		const x = number(1);
		const y = number(2);
		const w = number(3);
		const h = number(4);
		const angle = number(5) * Math.PI / 180;
		const center = { x: x + w / 2, y: y - h / 2 };
		for (const dx of [-w / 2, w / 2]) {
			for (const dy of [-h / 2, h / 2]) {
				points.push({ x: center.x + dx * Math.cos(angle) - dy * Math.sin(angle), y: center.y + dx * Math.sin(angle) + dy * Math.cos(angle) });
			}
		}
	}
	else if (source[0] === 'CIRCLE') {
		const x = number(1);
		const y = number(2);
		const radius = Math.abs(number(3));
		points.push({ x: x - radius, y: y - radius }, { x: x + radius, y: y + radius });
	}
	else {
		let last: Point | undefined;
		for (let i = 0; i < source.length;) {
			const token = source[i];
			if (token === 'L' || token === 'C') {
				// A Bezier curve is contained in its control polygon's bounding box.
				i += 1;
			}
			else if (token === 'ARC' || token === 'CARC') {
				if (!last)
					throw new Error('heater.error.readKeepoutFailed');
				const angle = number(i + 1) * Math.PI / 180;
				const end = { x: number(i + 2), y: number(i + 3) };
				const dx = end.x - last.x;
				const dy = end.y - last.y;
				if (Math.abs(angle) < 1e-10 || Math.abs(angle) >= 2 * Math.PI - 1e-10)
					throw new Error('heater.error.readKeepoutFailed');
				const factor = 1 / (2 * Math.tan(angle / 2));
				const center = { x: (last.x + end.x) / 2 - dy * factor, y: (last.y + end.y) / 2 + dx * factor };
				const radius = Math.hypot(last.x - center.x, last.y - center.y);
				const startAngle = Math.atan2(last.y - center.y, last.x - center.x);
				const positive = (value: number): number => (value % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
				for (let quadrant = 0; quadrant < 4; quadrant += 1) {
					const a = quadrant * Math.PI / 2;
					const sweep = angle > 0 ? positive(a - startAngle) : positive(startAngle - a);
					if (sweep <= Math.abs(angle) + 1e-10)
						points.push({ x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) });
				}
				points.push(end);
				last = end;
				i += 4;
			}
			else if (typeof token === 'number') {
				last = { x: number(i), y: number(i + 1) };
				points.push(last);
				i += 2;
			}
			else {
				throw new TypeError('heater.error.readKeepoutFailed');
			}
		}
	}
	if (points.length < 2)
		throw new Error('heater.error.readKeepoutFailed');
	const xs = points.map(point => pcbUnitToMm(point.x));
	const ys = points.map(point => pcbUnitToMm(point.y));
	const bounds = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
	if (bounds.right <= bounds.left || bounds.bottom <= bounds.top)
		throw new Error('heater.error.readKeepoutFailed');
	return bounds;
}
