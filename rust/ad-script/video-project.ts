/** The smallest unused positive suffix; pending creations reserve their name too. */
export function nextVideoProjectName(names: Iterable<string>) {
	const occupied = new Set(names);
	let number = 1;
	while (occupied.has("新建项目" + number)) number++;
	return "新建项目" + number;
}
