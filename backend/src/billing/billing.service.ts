import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { startOfDay, endOfDay, addDays, isBefore, differenceInDays, format } from 'date-fns';

const CUSTOMER_BILLING_SUMMARY_SELECT = {
    id: true,
    name: true,
    relationType: true,
    relationName: true,
    siteAddress: true,
    siteCity: true,
    siteState: true,
    sitePin: true,
    officeAddress: true,
    officeCity: true,
    officeState: true,
    officePin: true,
} as const;

@Injectable()
export class BillingService {
    constructor(private prisma: PrismaService) { }

    private getRunningMtrFactor(materialName: string, unit: string): number {
        if (unit?.trim().toLowerCase() !== 'nos/running mtr' || !/mtr/i.test(materialName)) {
            return 1;
        }
        // Prefer number immediately before "mtr" (e.g., "Pipe 3 Mtr", "3Mtr", "3.5 mtr", ".5 Mtr", "6-Mtr")
        const beforeMtr = materialName.match(/(\d+(?:\.\d+)?|\.\d+)\s*-?\s*mtr/i);
        if (beforeMtr) {
            const val = parseFloat(beforeMtr[1]);
            return val > 0 ? val : 1;
        }
        // Fallback: number immediately after "mtr" (e.g., "Mtr 3", "Mtr-3.5")
        const afterMtr = materialName.match(/mtr\s*[-:]?\s*(\d+(?:\.\d+)?|\.\d+)/i);
        if (afterMtr) {
            const val = parseFloat(afterMtr[1]);
            return val > 0 ? val : 1;
        }
        // Final fallback: standalone number not tied to another unit (e.g., ignores "40mm", "10kg")
        const anyNum = materialName.match(/(?<!\d)(\d+(?:\.\d+)?|\.\d+)(?!\d|\s*(?:mm|cm|km|ft|inch|in|kg|gm|g)\b)/i);
        if (anyNum) {
            const val = parseFloat(anyNum[1]);
            return val > 0 ? val : 1;
        }
        return 1;
    }

    private buildRatesMap(agreementItems: any[]) {
        const rates = new Map<string, { rate: number, name: string, unit: string, hsn: string, sac: string, mtrFactor: number }>();
        agreementItems.forEach(item => {
            const name = item.material?.name || 'Unknown';
            const unit = item.rateAppliedAs || 'Nos/Days';
            rates.set(item.materialId, {
                rate: item.hireRate,
                name,
                unit,
                hsn: item.material?.hsn || '',
                sac: item.material?.sac || '',
                mtrFactor: this.getRunningMtrFactor(name, unit),
            });
        });
        return rates;
    }

    private isFutureMonth(month: number, year: number): boolean {
        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth() + 1;
        return year > currentYear || (year === currentYear && month > currentMonth);
    }

    /**
     * List all customers with active agreements who haven't been billed for the given month.
     */
    async getUnbilledCustomers(month: number, year: number) {
        if (this.isFutureMonth(month, year)) {
            return [];
        }

        const startDate = new Date(year, month - 1, 1);
        const endDate = new Date(year, month, 0); // Last day of month
        const today = new Date();
        const toDate = isBefore(today, endDate) ? today : endDate;

        // Fetch active agreements (with customer summary & rate items) and existing month bills in parallel
        const [agreements, existingBills] = await Promise.all([
            this.prisma.agreement.findMany({
                where: { status: 'Active' },
                select: {
                    id: true,
                    customerId: true,
                    customer: { select: CUSTOMER_BILLING_SUMMARY_SELECT },
                    items: {
                        select: {
                            materialId: true,
                            hireRate: true,
                            rateAppliedAs: true,
                            material: {
                                select: { name: true, hsn: true, sac: true },
                            },
                        },
                    },
                },
            }),
            this.prisma.bill.findMany({
                where: {
                    dateFrom: { gte: startDate },
                    dateTo: { lte: endDate },
                    status: { not: 'CANCELLED' },
                },
                select: { customerId: true },
            }),
        ]);

        const billedCustomerIds = new Set(existingBills.map(b => b.customerId));
        const unbilledAgreements = agreements.filter(a => !billedCustomerIds.has(a.customerId));

        if (unbilledAgreements.length === 0) {
            return [];
        }

        // Preserve findFirst semantics when resolving rates per customer
        const firstAgreementByCustomer = new Map<string, typeof unbilledAgreements[number]>();
        for (const a of unbilledAgreements) {
            if (!firstAgreementByCustomer.has(a.customerId)) {
                firstAgreementByCustomer.set(a.customerId, a);
            }
        }

        const candidateCustomerIds = Array.from(firstAgreementByCustomer.keys());

        // Single bulk query for all candidate customers' challans up to toDate
        const allChallans = await this.prisma.challan.findMany({
            where: {
                customerId: { in: candidateCustomerIds },
                date: { lte: toDate },
            },
            select: {
                customerId: true,
                date: true,
                type: true,
                transportationCost: true,
                greenTax: true,
                items: {
                    select: {
                        materialId: true,
                        quantity: true,
                    },
                },
            },
            orderBy: { date: 'asc' },
        });

        // Group challans by customerId and track who has at least one ISSUE challan
        const challansByCustomer = new Map<string, typeof allChallans>();
        const customersWithStock = new Set<string>();

        for (const ch of allChallans) {
            if (ch.type === 'ISSUE') {
                customersWithStock.add(ch.customerId);
            }
            let list = challansByCustomer.get(ch.customerId);
            if (!list) {
                list = [];
                challansByCustomer.set(ch.customerId, list);
            }
            list.push(ch);
        }

        const billableCustomers: any[] = [];

        for (const a of unbilledAgreements) {
            if (!customersWithStock.has(a.customerId)) continue;

            const customerChallans = challansByCustomer.get(a.customerId);
            if (!customerChallans || customerChallans.length === 0) continue;

            const rateSourceAgreement = firstAgreementByCustomer.get(a.customerId) || a;
            const rates = this.buildRatesMap(rateSourceAgreement.items);
            const periodData = this.calculateHandlingPeriods(startDate, toDate, customerChallans, rates);

            let transportationCost = 0;
            let greenTax = 0;
            for (const c of customerChallans) {
                transportationCost += c.transportationCost || 0;
                greenTax += c.greenTax || 0;
            }

            // Only include if there is actually an amount to bill (rent + transport + green tax)
            const checkTotal = periodData.totalAmount + transportationCost + greenTax;
            if (checkTotal > 0) {
                billableCustomers.push({
                    customerId: a.customerId,
                    customer: a.customer,
                    agreementId: a.id,
                    fromDate: periodData.period.start,
                    toDate: periodData.period.end,
                });
            }
        }

        return billableCustomers;
    }

    /**
     * List all active bills for a given month.
     */
    async getBillsByMonth(month: number, year: number, includeItems = false) {
        const startDate = new Date(year, month - 1, 1);
        const endDate = new Date(year, month, 0);

        if (!includeItems) {
            return this.prisma.bill.findMany({
                where: {
                    dateFrom: { gte: startDate },
                    dateTo: { lte: endDate },
                    status: { not: 'CANCELLED' },
                },
                select: {
                    id: true,
                    billNumber: true,
                    customerId: true,
                    dateFrom: true,
                    dateTo: true,
                    totalAmount: true,
                    grandTotal: true,
                    status: true,
                    createdAt: true,
                    customer: { select: CUSTOMER_BILLING_SUMMARY_SELECT },
                },
                orderBy: { createdAt: 'desc' },
            });
        }

        const bills = await this.prisma.bill.findMany({
            where: {
                dateFrom: { gte: startDate },
                dateTo: { lte: endDate },
                status: { not: 'CANCELLED' },
            },
            include: {
                customer: true,
                items: true,
            },
            orderBy: { createdAt: 'desc' },
        });

        // Manually fetch materials and map HSN/SAC
        const materialIds = new Set<string>();
        bills.forEach(b => b.items.forEach(i => i.materialId && materialIds.add(i.materialId)));

        if (materialIds.size > 0) {
            const materials = await this.prisma.material.findMany({
                where: { id: { in: Array.from(materialIds) } },
                select: { id: true, hsn: true, sac: true }
            });

            const matMap = new Map(materials.map(m => [m.id, m]));

            bills.forEach(b => {
                b.items = b.items.map(item => {
                    const mat = item.materialId ? matMap.get(item.materialId) : null;
                    return { ...item, hsn: mat?.hsn || mat?.sac || '' };
                });
            });
        }

        return bills;
    }

    /**
     * Dynamically filter finalized bills based on optional Year, Month, Customer ID, or array of Customer IDs, or Date Range.
     */
    async getFilteredBills(filters: { year?: string; month?: string; customerId?: string; customerIds?: string; fromDate?: string; toDate?: string }) {
        const whereClause: any = { status: { not: 'CANCELLED' } };

        if (filters.fromDate && filters.toDate) {
            whereClause.dateTo = {
                gte: new Date(filters.fromDate),
                lte: new Date(filters.toDate),
            };
        } else if (filters.year) {
            const yearNum = parseInt(filters.year);
            const startOfYear = new Date(yearNum, 0, 1);
            const endOfYear = new Date(yearNum, 11, 31, 23, 59, 59);

            if (filters.month) {
                // If both Month and Year are provided
                const monthNum = parseInt(filters.month);
                const startOfMonth = new Date(yearNum, monthNum - 1, 1);
                const endOfMonth = new Date(yearNum, monthNum, 0, 23, 59, 59);
                whereClause.dateFrom = { gte: startOfMonth };
                whereClause.dateTo = { lte: endOfMonth };
            } else {
                // Only Year provided
                whereClause.dateFrom = { gte: startOfYear };
                whereClause.dateTo = { lte: endOfYear };
            }
        }

        if (filters.customerId) {
            whereClause.customerId = filters.customerId;
        }

        if (filters.customerIds) {
            const idsList = filters.customerIds.split(',').map(id => id.trim()).filter(id => id !== '');
            if (idsList.length > 0) {
                whereClause.customerId = { in: idsList };
            }
        }

        const bills = await this.prisma.bill.findMany({
            where: whereClause,
            include: {
                customer: true,
                items: true,
            },
            orderBy: { createdAt: 'desc' },
        });

        // Manually fetch materials and map HSN/SAC
        const materialIds = new Set<string>();
        bills.forEach(b => b.items.forEach(i => i.materialId && materialIds.add(i.materialId)));

        if (materialIds.size > 0) {
            const materials = await this.prisma.material.findMany({
                where: { id: { in: Array.from(materialIds) } },
                select: { id: true, hsn: true, sac: true }
            });

            const matMap = new Map(materials.map(m => [m.id, m]));

            bills.forEach(b => {
                b.items = b.items.map(item => {
                    const mat = item.materialId ? matMap.get(item.materialId) : null;
                    return { ...item, hsn: mat?.hsn || mat?.sac || '' };
                });
            });
        }

        return bills;
    }

    /**
     * Get a single bill by ID with all details.
     */
    async getBillById(id: string) {
        const bill = await this.prisma.bill.findUnique({
            where: { id },
            include: {
                customer: true,
                items: true,
            },
        });

        if (!bill) {
            throw new NotFoundException('Bill not found');
        }

        const materialIds = bill.items.filter(i => i.materialId).map(i => i.materialId as string);
        if (materialIds.length > 0) {
            const materials = await this.prisma.material.findMany({
                where: { id: { in: materialIds } },
                select: { id: true, hsn: true, sac: true }
            });
            const matMap = new Map(materials.map(m => [m.id, m]));
            bill.items = bill.items.map(item => {
                const mat = item.materialId ? matMap.get(item.materialId) : null;
                return { ...item, hsn: mat?.hsn || mat?.sac || '' };
            });
        }

        return bill;
    }

    private async buildBillPreview(customerId: string, startDate: Date, endDate: Date) {
        const [agreement, challans, customerRec] = await Promise.all([
            this.prisma.agreement.findFirst({
                where: { customerId, status: 'Active' },
                include: { items: { include: { material: true } } },
            }),
            this.prisma.challan.findMany({
                where: {
                    customerId,
                    date: { lte: endDate },
                },
                include: { items: true },
                orderBy: { date: 'asc' },
            }),
            this.prisma.customer.findUnique({
                where: { id: customerId },
                select: { ledgerAccountId: true },
            }),
        ]);

        if (!agreement) {
            throw new NotFoundException('No active agreement found for this customer');
        }

        const rates = this.buildRatesMap(agreement.items);
        const periodData = this.calculateHandlingPeriods(startDate, endDate, challans, rates);

        const transportationCost = challans.reduce((sum, c) => sum + (c.transportationCost || 0), 0);
        const transportationCount = challans.filter(c => c.transportationCost && c.transportationCost > 0).length;

        const greenTax = challans.reduce((sum, c) => sum + (c.greenTax || 0), 0);
        const greenTaxCount = challans.filter(c => c.greenTax && c.greenTax > 0).length;

        const ledgerAccountId = customerRec?.ledgerAccountId || customerId;
        const advanceReceipts = await this.prisma.transaction.findMany({
            where: {
                ledgerAccountId,
                type: 'RECEIPT',
                date: { gte: startDate, lte: endDate },
                linkedBillId: null
            }
        });
        const advanceAmount = advanceReceipts.reduce((sum, t) => sum + t.amount, 0);

        return {
            customerId,
            ...periodData,
            transportationCost,
            transportationCount,
            greenTax,
            greenTaxCount,
            advanceAmount,
            advanceReceiptIds: advanceReceipts.map(r => r.id),
            generatedAt: new Date(),
        };
    }

    /**
     * Generate bill preview for a customer for a given month.
     */
    async generateBill(customerId: string, month: number, year: number) {
        if (this.isFutureMonth(month, year)) {
            throw new BadRequestException('Cannot generate bill for a future month');
        }

        const startDate = new Date(year, month - 1, 1);
        const endDate = new Date(year, month, 0);
        const today = new Date();
        const toDate = isBefore(today, endDate) ? today : endDate;

        return this.buildBillPreview(customerId, startDate, toDate);
    }

    /**
     * Generate bill for a customer with a custom date range.
     */
    async generateBillCustomRange(customerId: string, fromDate: Date, toDate: Date) {
        const startDate = new Date(fromDate);
        const endDate = endOfDay(new Date(toDate));
        const maxEnd = endOfDay(new Date());

        if (startDate > maxEnd || startOfDay(new Date(toDate)) > maxEnd) {
            throw new BadRequestException('Cannot generate bill beyond the current date');
        }

        return this.buildBillPreview(customerId, startDate, endDate);
    }

    /**
     * Finalize a custom date range bill (preview + create in one step).
     */
    async finalizeCustomBill(customerId: string, fromDate: Date, toDate: Date) {
        const preview = await this.generateBillCustomRange(customerId, fromDate, toDate);
        return this.createBill({
            customerId,
            dateFrom: preview.period.start,
            dateTo: preview.period.end,
            totalAmount: preview.totalAmount,
            transportationCost: preview.transportationCost,
            transportationCount: preview.transportationCount,
            greenTax: preview.greenTax,
            greenTaxCount: preview.greenTaxCount,
            advanceAmount: preview.advanceAmount,
            advanceReceiptIds: preview.advanceReceiptIds,
            items: preview.items,
        });
    }

    private calculateHandlingPeriods(
        startDate: Date,
        endDate: Date,
        challans: any[],
        rates: Map<string, { rate: number, name: string, unit: string, hsn: string, sac: string, mtrFactor?: number }>
    ) {
        const billItems: any[] = [];

        // 1. Calculate Opening Stock as of startDate & bucket in-period challans by day
        const stockState = new Map<string, number>();
        const startDayTime = startOfDay(startDate).getTime();
        const endDayTime = startOfDay(endDate).getTime();

        const historyChallans: any[] = [];
        const challansByDay = new Map<number, any[]>();
        let firstChallanInPeriod: any = null;

        for (const c of challans) {
            const cDate = new Date(c.date);
            const cDayTime = startOfDay(cDate).getTime();
            if (cDayTime < startDayTime) {
                historyChallans.push(c);
            } else {
                if (!firstChallanInPeriod && !isBefore(cDate, startDate) && cDate <= endDate) {
                    firstChallanInPeriod = c;
                }
                if (cDayTime <= endDayTime) {
                    let bucket = challansByDay.get(cDayTime);
                    if (!bucket) {
                        bucket = [];
                        challansByDay.set(cDayTime, bucket);
                    }
                    bucket.push(c);
                }
            }
        }

        historyChallans.forEach(challan => {
            if (challan.type === 'ISSUE') {
                challan.items.forEach((i: any) => {
                    const current = stockState.get(i.materialId) || 0;
                    stockState.set(i.materialId, current + i.quantity);
                });
            } else if (challan.type === 'RETURN') {
                challan.items.forEach((i: any) => {
                    const current = stockState.get(i.materialId) || 0;
                    stockState.set(i.materialId, Math.max(0, current - i.quantity));
                });
            }
        });

        // Some bills might not have any history but start in the middle of the month
        const hasOpeningStock = Array.from(stockState.values()).some(balance => balance > 0);
        let actualStartDate = startDate;

        if (!hasOpeningStock && firstChallanInPeriod) {
            actualStartDate = startOfDay(new Date(firstChallanInPeriod.date));
        }

        let currentDate = new Date(actualStartDate);

        // Track active periods: Map of materialId -> period info
        const activePeriods = new Map<string, { fromDate: Date, balance: number, description: string }>();
        const materialFirstRow = new Set<string>();

        const closePeriod = (materialId: string, toDate: Date) => {
            const active = activePeriods.get(materialId);
            if (active && active.balance > 0) {
                const days = differenceInDays(startOfDay(toDate), startOfDay(active.fromDate)) + 1;

                if (days > 0) {
                    const rateInfo = rates.get(materialId);
                    const rate = rateInfo?.rate || 0;
                    const mtrFactor = rateInfo?.mtrFactor || 1;
                    const rawNo = active.balance * days * mtrFactor;
                    const no = mtrFactor === 1 ? rawNo : Math.round(rawNo * 10000) / 10000;
                    const matName = rateInfo?.name || 'Unknown';

                    billItems.push({
                        materialId,
                        materialName: matName,
                        challanNumber: '', // Not used anymore for sorting
                        description: active.description,
                        hsn: rateInfo?.hsn || rateInfo?.sac || '',
                        fromDate: active.fromDate,
                        toDate: toDate,
                        balance: active.balance,
                        days,
                        quantityDays: no,
                        rate,
                        amount: no * rate,
                        unit: rateInfo?.unit || 'Nos/Days'
                    });
                }
            }
        };

        // Open initial periods for opening stock
        stockState.forEach((balance, materialId) => {
            if (balance > 0) {
                const rateInfo = rates.get(materialId);
                const matName = rateInfo?.name || 'Unknown';
                activePeriods.set(materialId, { fromDate: new Date(actualStartDate), balance, description: matName });
                materialFirstRow.add(materialId);
            }
        });

        // Process day by day using O(1) day lookup
        while (currentDate <= endDate) {
            const daysChallans = challansByDay.get(startOfDay(currentDate).getTime());

            if (daysChallans && daysChallans.length > 0) {
                // Calculate net change per material for this day
                const dailyChange = new Map<string, number>();

                daysChallans.forEach(challan => {
                    if (challan.type === 'ISSUE') {
                        challan.items.forEach((i: any) => {
                            const current = dailyChange.get(i.materialId) || 0;
                            dailyChange.set(i.materialId, current + i.quantity);
                        });
                    } else if (challan.type === 'RETURN') {
                        challan.items.forEach((i: any) => {
                            const current = dailyChange.get(i.materialId) || 0;
                            dailyChange.set(i.materialId, current - i.quantity);
                        });
                    }
                });

                dailyChange.forEach((netChange, materialId) => {
                    if (netChange !== 0) {
                        const prevBalance = stockState.get(materialId) || 0;
                        const newBalance = Math.max(0, prevBalance + netChange);

                        // If there is an active period, close it at the day before
                        if (activePeriods.has(materialId) && prevBalance > 0) {
                            if (currentDate > activePeriods.get(materialId)!.fromDate) {
                                closePeriod(materialId, addDays(currentDate, -1));
                            }
                        }

                        // Determine description for the new period
                        let description = '';
                        if (!materialFirstRow.has(materialId)) {
                            const rateInfo = rates.get(materialId);
                            description = rateInfo?.name || 'Unknown';
                            materialFirstRow.add(materialId);
                        } else {
                            description = `${prevBalance} ${netChange >= 0 ? '+' : '-'} ${Math.abs(netChange)}`;
                        }

                        // Start new period with new balance
                        if (newBalance > 0) {
                            activePeriods.set(materialId, { fromDate: new Date(currentDate), balance: newBalance, description });
                        } else {
                            activePeriods.delete(materialId);
                            // Explicitly push the 0 balance row for informational purposes
                            const rateInfo = rates.get(materialId);
                            billItems.push({
                                materialId,
                                materialName: rateInfo?.name || 'Unknown',
                                challanNumber: '',
                                description,
                                hsn: rateInfo?.hsn || rateInfo?.sac || '',
                                fromDate: new Date(currentDate),
                                toDate: new Date(currentDate),
                                balance: 0,
                                days: 0,
                                quantityDays: 0,
                                rate: rateInfo?.rate || 0,
                                amount: 0,
                                unit: rateInfo?.unit || 'Nos/Days'
                            });
                        }

                        stockState.set(materialId, newBalance);
                    }
                });
            }

            currentDate = addDays(currentDate, 1);
        }

        // Close all remaining periods at endDate
        activePeriods.forEach((_val, materialId) => {
            closePeriod(materialId, endDate);
        });

        // Sort items by materialName, then fromDate
        billItems.sort((a, b) => {
            if (a.materialName !== b.materialName) return a.materialName.localeCompare(b.materialName);
            return a.fromDate.getTime() - b.fromDate.getTime();
        });

        const totalAmount = billItems.reduce((sum, item) => sum + item.amount, 0);

        return {
            period: { start: actualStartDate, end: endDate },
            items: billItems,
            totalAmount
        };
    }

    /**
     * Finalize bills for multiple customers at once.
     */
    async finalizeBills(customerIds: string[], month: number, year: number) {
        if (this.isFutureMonth(month, year)) {
            throw new BadRequestException('Cannot finalize bills for a future month');
        }

        const results: any[] = [];

        for (const customerId of customerIds) {
            try {
                const preview = await this.generateBill(customerId, month, year);
                const bill = await this.createBill({
                    customerId,
                    dateFrom: preview.period.start,
                    dateTo: preview.period.end,
                    totalAmount: preview.totalAmount,
                    transportationCost: preview.transportationCost,
                    transportationCount: preview.transportationCount,
                    greenTax: preview.greenTax,
                    greenTaxCount: preview.greenTaxCount,
                    advanceAmount: preview.advanceAmount,
                    advanceReceiptIds: preview.advanceReceiptIds,
                    items: preview.items,
                });
                results.push({ customerId, success: true, bill });
            } catch (error: any) {
                results.push({ customerId, success: false, error: error.message });
            }
        }

        return results;
    }

    /**
     * Save Bill to DB with GST calculation.
     * GST Rule: Same state → CGST (9%) + SGST (9%), Different state → IGST (18%)
     */
    async createBill(data: any) {
        return this.prisma.$transaction(async (tx) => {
            const count = await tx.bill.count();
            const billNumber = `BILL${String(count + 1).padStart(5, '0')}`;

            // Fetch company and customer to compare states
            const company = await tx.company.findFirst();
            const customer = await tx.customer.findUnique({ where: { id: data.customerId } });

            const companyState = (company?.state || '').trim().toLowerCase();
            const customerState = (customer?.officeState || '').trim().toLowerCase();

            const hasGst = Boolean(company?.gstin && company.gstin.trim() !== '');
            const gstOnTransport = Boolean(hasGst && company?.gstOnTransportation);

            const GST_RATE = hasGst ? 18 : 0; // 18% total GST

            const subTotal = data.totalAmount;
            const transport = data.transportationCost || 0;
            const greenTax = data.greenTax || 0;
            const baseAmount = subTotal + transport + greenTax;

            // Taxable amount includes transport and green tax only if gstOnTransportation is true
            const taxableAmount = subTotal + (gstOnTransport ? (transport + greenTax) : 0);

            const isIntraState = companyState && customerState && companyState === customerState;

            let cgst = 0;
            let sgst = 0;
            let igst = 0;
            let gstType: string | null = null;

            if (hasGst) {
                if (isIntraState) {
                    gstType = 'CGST_SGST';
                    cgst = Math.round((taxableAmount * (GST_RATE / 2) / 100) * 100) / 100;
                    sgst = Math.round((taxableAmount * (GST_RATE / 2) / 100) * 100) / 100;
                } else {
                    gstType = 'IGST';
                    igst = Math.round((taxableAmount * GST_RATE / 100) * 100) / 100;
                }
            }

            const grandTotal = Math.round((baseAmount + cgst + sgst + igst) * 100) / 100;

            const bill = await tx.bill.create({
                data: {
                    billNumber,
                    customerId: data.customerId,
                    dateFrom: new Date(data.dateFrom),
                    dateTo: new Date(data.dateTo),
                    totalAmount: subTotal,
                    taxableAmount: taxableAmount,
                    transportationCost: transport,
                    transportationCount: data.transportationCount || 0,
                    greenTax: greenTax,
                    greenTaxCount: data.greenTaxCount || 0,
                    gstType,
                    gstRate: GST_RATE,
                    cgst,
                    sgst,
                    igst,
                    grandTotal,
                    advanceAmount: data.advanceAmount || 0,
                    status: 'FINALIZED',
                    items: {
                        create: data.items.map((item: any) => ({
                            description: item.description || item.materialName || `Rent for material`,
                            quantity: item.quantityDays,
                            rate: item.rate,
                            amount: item.amount,
                            materialId: item.materialId,
                            fromDate: item.fromDate ? new Date(item.fromDate) : null,
                            toDate: item.toDate ? new Date(item.toDate) : null,
                            balance: item.balance || 0,
                            days: item.days || 0,
                        }))
                    }
                },
                include: {
                },
            });

            // Add an automatic Transaction record for this bill
            await tx.transaction.create({
                data: {
                    ledgerAccountId: data.customerId,
                    date: new Date(data.dateTo), // post date is usually the end of the billing cycle
                    type: 'BILL',
                    amount: grandTotal,
                    referenceId: bill.id,
                    description: `Generated Bill #${billNumber} for period ${format(new Date(data.dateFrom), 'dd/MM/yyyy')} to ${format(new Date(data.dateTo), 'dd/MM/yyyy')}`
                }
            });

            if (data.advanceReceiptIds && data.advanceReceiptIds.length > 0) {
                await tx.transaction.updateMany({
                    where: { id: { in: data.advanceReceiptIds } },
                    data: { linkedBillId: bill.id }
                });
            }

            return bill;
        });
    }

    /**
     * Cancel a bill.
     */
    async cancelBill(id: string) {
        const bill = await this.prisma.bill.findUnique({ where: { id } });

        if (!bill) {
            throw new NotFoundException('Bill not found');
        }

        if (bill.status === 'CANCELLED') {
            throw new BadRequestException('Bill is already cancelled');
        }

        return this.prisma.$transaction(async (tx) => {
            // Update bill status
            const updatedBill = await tx.bill.update({
                where: { id },
                data: { status: 'CANCELLED' },
            });

            // Remove any associated ledger transactions
            await tx.transaction.deleteMany({
                where: { referenceId: id },
            });

            return updatedBill;
        });
    }
}







