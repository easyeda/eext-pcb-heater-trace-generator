/** Binary heap; callers supply a stable tie breaker when order matters. */
export class MinHeap<T> {
	private readonly entries: T[] = [];

	constructor(private readonly compare: (a: T, b: T) => number) {}

	push(value: T): void {
		let index = this.entries.length;
		this.entries.push(value);
		while (index > 0) {
			const parent = (index - 1) >> 1;
			if (this.compare(this.entries[parent], value) <= 0)
				break;
			this.entries[index] = this.entries[parent];
			index = parent;
		}
		this.entries[index] = value;
	}

	pop(): T | undefined {
		const first = this.entries[0];
		const last = this.entries.pop();
		if (this.entries.length > 0 && last !== undefined) {
			let index = 0;
			while (index * 2 + 1 < this.entries.length) {
				let child = index * 2 + 1;
				if (child + 1 < this.entries.length && this.compare(this.entries[child + 1], this.entries[child]) < 0)
					child += 1;
				if (this.compare(last, this.entries[child]) <= 0)
					break;
				this.entries[index] = this.entries[child];
				index = child;
			}
			this.entries[index] = last;
		}
		return first;
	}
}
