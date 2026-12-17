import { AgreementsService } from './agreements.service';

describe('AgreementsService - create agreementId generation', () => {
    it('uses max existing AGRMT number + 1 even when earlier agreements were deleted', async () => {
        const mockPrisma = {
            agreement: {
                findMany: jest.fn().mockResolvedValue([
                    { agreementId: 'AGRMT-000001' },
                    { agreementId: 'AGRMT-000005' },
                ]),
                create: jest.fn().mockImplementation(async ({ data }) => ({ id: 'new-id', ...data })),
            },
        };

        const service = new AgreementsService(mockPrisma as any);
        const result = await service.create({
            customerId: 'cust-1',
            validFrom: '2026-12-17',
            items: [],
        });

        expect(mockPrisma.agreement.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    agreementId: 'AGRMT-000006',
                }),
            }),
        );
        expect(result.agreementId).toBe('AGRMT-000006');
    });

    it('starts at AGRMT-000001 when no agreements exist', async () => {
        const mockPrisma = {
            agreement: {
                findMany: jest.fn().mockResolvedValue([]),
                create: jest.fn().mockImplementation(async ({ data }) => ({ id: 'new-id', ...data })),
            },
        };

        const service = new AgreementsService(mockPrisma as any);
        const result = await service.create({
            customerId: 'cust-1',
            validFrom: '2026-12-17',
            items: [],
        });

        expect(result.agreementId).toBe('AGRMT-000001');
    });

    it('retries when a concurrent P2002 unique constraint collision occurs on agreement_id', async () => {
        const p2002Error = Object.assign(new Error('Unique constraint failed'), {
            code: 'P2002',
            meta: { target: ['agreement_id'] },
        });

        const mockPrisma = {
            agreement: {
                findMany: jest
                    .fn()
                    .mockResolvedValueOnce([{ agreementId: 'AGRMT-000002' }])
                    .mockResolvedValueOnce([{ agreementId: 'AGRMT-000002' }, { agreementId: 'AGRMT-000003' }]),
                create: jest
                    .fn()
                    .mockRejectedValueOnce(p2002Error)
                    .mockImplementationOnce(async ({ data }) => ({ id: 'new-id', ...data })),
            },
        };

        const service = new AgreementsService(mockPrisma as any);
        const result = await service.create({
            customerId: 'cust-1',
            validFrom: '2026-12-17',
            items: [],
        });

        expect(mockPrisma.agreement.create).toHaveBeenCalledTimes(2);
        expect(result.agreementId).toBe('AGRMT-000004');
    });
});
