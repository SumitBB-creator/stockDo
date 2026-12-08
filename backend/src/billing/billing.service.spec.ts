import { BillingService } from './billing.service';

describe('BillingService - Nos/Running Mtr calculation', () => {
    let service: BillingService;

    beforeEach(() => {
        service = new BillingService({} as any);
    });

    const runPeriodCalc = (materialName: string, rateAppliedAs: string, hireRate: number, quantity: number) => {
        const rates = (service as any).buildRatesMap([
            {
                materialId: 'mat-1',
                hireRate,
                rateAppliedAs,
                material: { name: materialName, hsn: '7308', sac: '' },
            },
        ]);

        const challans = [
            {
                date: new Date(2026, 10, 15), // Nov 15 -> opening stock for Dec 1-30
                type: 'ISSUE',
                items: [{ materialId: 'mat-1', quantity }],
            },
        ];

        const startDate = new Date(2026, 11, 1); // Dec 1
        const endDate = new Date(2026, 11, 30);  // Dec 30 (30 days)
        return (service as any).calculateHandlingPeriods(startDate, endDate, challans, rates);
    };

    it.each([
        'M.S. Pipe 3 Mtr',
        'M.S. Pipe 3Mtr',
        'M.S. Pipe 3 mtr',
        'M.S. Pipe 3mtr',
        'M.S. Pipe 3-Mtr',
        'M.S. Pipe 3 Mtrs',
        'M.S. Pipe (3 Mtr)',
        'M.S. Pipe Mtr 3',
    ])('multiplies quantityDays by 3 for "%s"', (materialName) => {
        const result = runPeriodCalc(materialName, 'Nos/Running Mtr', 0.5, 100);
        expect(result.items).toHaveLength(1);
        expect(result.items[0].balance).toBe(100);
        expect(result.items[0].days).toBe(30);
        expect(result.items[0].quantityDays).toBe(9000);
        expect(result.items[0].amount).toBe(4500);
        expect(result.totalAmount).toBe(4500);
    });

    it('extracts decimal meter number next to mtr rather than earlier numbers in name', () => {
        const result = runPeriodCalc('40mm Pipe 3.5 Mtr', 'Nos/Running Mtr', 2, 10);
        expect(result.items[0].balance).toBe(10);
        expect(result.items[0].days).toBe(30);
        expect(result.items[0].quantityDays).toBe(1050);
        expect(result.items[0].amount).toBe(2100);
    });

    it('extracts leading decimal meter number like ".5 Mtr"', () => {
        const result = runPeriodCalc('M.S. Pipe .5 Mtr', 'Nos/Running Mtr', 2, 10);
        expect(result.items[0].quantityDays).toBe(150);
        expect(result.items[0].amount).toBe(300);
    });

    it('does not confuse other unit numbers (e.g. 40mm) when no meter number exists', () => {
        const result = runPeriodCalc('40mm Pipe (Mtr)', 'Nos/Running Mtr', 0.5, 100);
        expect(result.items[0].quantityDays).toBe(3000);
        expect(result.items[0].amount).toBe(1500);
    });

    it('keeps quantityDays unchanged when material name does not contain mtr', () => {
        const result = runPeriodCalc('Ledger Blade 2', 'Nos/Running Mtr', 0.5, 100);
        expect(result.items[0].balance).toBe(100);
        expect(result.items[0].quantityDays).toBe(3000);
        expect(result.items[0].amount).toBe(1500);
    });

    it('keeps quantityDays unchanged when rateAppliedAs is not Nos/Running Mtr', () => {
        const result = runPeriodCalc('M.S. Pipe 3 Mtr', 'Nos/Days', 0.5, 100);
        expect(result.items[0].balance).toBe(100);
        expect(result.items[0].quantityDays).toBe(3000);
        expect(result.items[0].amount).toBe(1500);
    });
});

describe('BillingService - Future date/month restrictions', () => {
    let service: BillingService;

    beforeEach(() => {
        service = new BillingService({} as any);
    });

    it('returns empty array from getUnbilledCustomers for a future month', async () => {
        const now = new Date();
        const futureMonth = now.getMonth() === 11 ? 1 : now.getMonth() + 2;
        const futureYear = now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear();

        const result = await service.getUnbilledCustomers(futureMonth, futureYear);
        expect(result).toEqual([]);
    });

    it('throws BadRequestException from generateBill and finalizeBills for a future month', async () => {
        const now = new Date();
        const futureMonth = now.getMonth() === 11 ? 1 : now.getMonth() + 2;
        const futureYear = now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear();

        await expect(service.generateBill('cust-1', futureMonth, futureYear)).rejects.toThrow('Cannot generate bill for a future month');
        await expect(service.finalizeBills(['cust-1'], futureMonth, futureYear)).rejects.toThrow('Cannot finalize bills for a future month');
    });

    it('throws BadRequestException from generateBillCustomRange when date is after today', async () => {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);

        await expect(service.generateBillCustomRange('cust-1', new Date(), tomorrow)).rejects.toThrow('Cannot generate bill beyond the current date');
    });
});
