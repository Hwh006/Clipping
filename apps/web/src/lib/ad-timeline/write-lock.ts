/** Native timeline writes save the entire project, even when editing one scene. */
export function projectTimelineWriteLock(projectId: string) {
	return "opencut-work-track:" + projectId;
}
