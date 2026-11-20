import { useEffect, useState } from "react";
import { fetchSounds, soundFetchError } from "./fetch-sounds";
import { useSoundsStore } from "@/sounds/sounds-store";

export function useSoundSearch({
	query,
	commercialOnly,
}: {
	query: string;
	commercialOnly: boolean;
}) {
	const {
		searchResults,
		isSearching,
		searchError,
		currentPage,
		hasNextPage,
		isLoadingMore,
		totalCount,
		setSearchResults,
		setSearching,
		setSearchError,
		setCurrentPage,
		setHasNextPage,
		setTotalCount,
		setLoadingMore,
		appendSearchResults,
		appendTopSounds,
		resetPagination,
	} = useSoundsStore();

	const [loadAttempt, setLoadAttempt] = useState(0);

	const loadMore = async () => {
		if (isLoadingMore || !hasNextPage) return;

		try {
			setLoadingMore({ loading: true });
			setSearchError({ error: null });
			const nextPage = currentPage + 1;

			const searchParams = new URLSearchParams({
				page: nextPage.toString(),
				type: "effects",
			});

			if (query.trim()) {
				searchParams.set("q", query);
			}

			searchParams.set("commercial_only", commercialOnly.toString());
			const data = await fetchSounds({ params: searchParams });
			if (query.trim()) {
				appendSearchResults({ results: data.results });
			} else {
				appendTopSounds({ results: data.results });
			}
			setCurrentPage({ page: nextPage });
			setHasNextPage({ hasNext: !!data.next });
			setTotalCount({ count: data.count });
		} catch (error) {
			setSearchError({ error: soundFetchError(error) });
		} finally {
			setLoadingMore({ loading: false });
		}
	};

	useEffect(() => {
		if (!query.trim()) {
			setSearchResults({ results: [] });
			setSearching({ searching: false });
			setSearchError({ error: null });
			return;
		}

		const controller = new AbortController();

		const timeoutId = setTimeout(async () => {
			setSearching({ searching: true });
			setSearchError({ error: null });
			resetPagination();
			try {
				const data = await fetchSounds(
					{ params: new URLSearchParams({ q: query,type: "effects",page: "1" }),signal: controller.signal },
				);
				if (controller.signal.aborted) return;
				setSearchResults({ results: data.results });
				setHasNextPage({ hasNext: !!data.next });
				setTotalCount({ count: data.count });
				setCurrentPage({ page: 1 });
			} catch (error) {
				if (!controller.signal.aborted) {
					setSearchResults({ results: [] });
					setSearchError({ error: soundFetchError(error) });
				}
			} finally {
				if (!controller.signal.aborted) setSearching({ searching: false });
			}
		}, 300);

		return () => {
			clearTimeout(timeoutId);
			controller.abort();
		};
	}, [
		query,
		loadAttempt,
		setSearchResults,
		setSearching,
		setSearchError,
		setCurrentPage,
		setHasNextPage,
		setTotalCount,
		resetPagination,
	]);

	return {
		results: searchResults,
		isLoading: isSearching,
		error: searchError,
		retry: () => setLoadAttempt((attempt) => attempt + 1),
		loadMore,
		hasNextPage,
		isLoadingMore,
		totalCount,
	};
}
