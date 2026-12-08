import { create } from 'zustand';

export interface MonthBillingCache {
    unbilled?: any[];
    prepared?: any[];
    unbilledFetchedAt?: number;
    preparedFetchedAt?: number;
}

interface BillingCacheState {
    byMonth: Record<string, MonthBillingCache>;
    setUnbilled: (monthKey: string, data: any[]) => void;
    setPrepared: (monthKey: string, data: any[]) => void;
    invalidateMonth: (monthKey: string) => void;
    invalidateAll: () => void;
}

export const getBillingMonthKey = (month: number, year: number) => `${year}-${month}`;

export const useBillingCacheStore = create<BillingCacheState>((set) => ({
    byMonth: {},
    setUnbilled: (monthKey, data) =>
        set((state) => ({
            byMonth: {
                ...state.byMonth,
                [monthKey]: {
                    ...state.byMonth[monthKey],
                    unbilled: data,
                    unbilledFetchedAt: Date.now(),
                },
            },
        })),
    setPrepared: (monthKey, data) =>
        set((state) => ({
            byMonth: {
                ...state.byMonth,
                [monthKey]: {
                    ...state.byMonth[monthKey],
                    prepared: data,
                    preparedFetchedAt: Date.now(),
                },
            },
        })),
    invalidateMonth: (monthKey) =>
        set((state) => {
            const next = { ...state.byMonth };
            delete next[monthKey];
            return { byMonth: next };
        }),
    invalidateAll: () => set({ byMonth: {} }),
}));

