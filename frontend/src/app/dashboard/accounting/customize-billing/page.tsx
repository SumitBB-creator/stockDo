'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { format } from 'date-fns';
import { Loader2, Search, FileText, Printer, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { fetchCompany, fetchCustomers, previewCustomBill, finalizeCustomBill } from '@/lib/api';
import { useToast } from '@/components/ui/use-toast';
import { formatCustomerAddress } from '@/lib/utils';
import { DatePicker } from '@/components/ui/date-picker';
import BillDocument from '@/components/billing/BillDocument';

const PDFViewer = dynamic(
    () => import('@react-pdf/renderer').then((mod) => mod.PDFViewer),
    {
        ssr: false,
        loading: () => (
            <div className="flex justify-center items-center h-full bg-muted/30 rounded-md border">
                <Loader2 className="h-5 w-5 animate-spin mr-2" />
                Loading PDF Viewer...
            </div>
        ),
    }
);

const PDFDownloadLink = dynamic(
    () => import('@react-pdf/renderer').then((mod) => mod.PDFDownloadLink),
    { ssr: false }
);

export default function CustomizeBillingPage() {
    const router = useRouter();
    const { toast } = useToast();
    const [customers, setCustomers] = useState<any[]>([]);
    const [company, setCompany] = useState<any>(null);
    const [selectedCustomerId, setSelectedCustomerId] = useState('');
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');
    const [preview, setPreview] = useState<any>(null);
    const [previewing, setPreviewing] = useState(false);
    const [preparingPrint, setPreparingPrint] = useState(false);
    const [finalizing, setFinalizing] = useState(false);
    const [showEstimatePdf, setShowEstimatePdf] = useState(false);

    useEffect(() => {
        loadInitialData();
    }, []);

    const loadInitialData = async () => {
        try {
            const [customersData, companyData] = await Promise.all([
                fetchCustomers(),
                fetchCompany(),
            ]);
            setCustomers(customersData);
            setCompany(companyData);
        } catch (error) {
            console.error('Failed to load initial billing data:', error);
        }
    };

    const todayStr = format(new Date(), 'yyyy-MM-dd');

    const validateSelection = () => {
        if (!selectedCustomerId || !fromDate || !toDate) {
            toast({ title: "Error", description: "Please select a customer and date range", variant: "destructive" });
            return false;
        }
        if (fromDate > todayStr || toDate > todayStr) {
            toast({ title: "Error", description: "Dates cannot be beyond today's date", variant: "destructive" });
            return false;
        }
        if (new Date(fromDate) > new Date(toDate)) {
            toast({ title: "Error", description: "From Date must be before To Date", variant: "destructive" });
            return false;
        }
        return true;
    };

    const handlePreview = async () => {
        if (!validateSelection()) return;

        setPreviewing(true);
        setPreview(null);
        try {
            const data = await previewCustomBill(selectedCustomerId, fromDate, toDate);
            setPreview(data);
        } catch (error: any) {
            toast({
                title: "Error",
                description: error.response?.data?.message || "Failed to generate preview",
                variant: "destructive"
            });
        } finally {
            setPreviewing(false);
        }
    };

    // Generates preview in memory only (nothing saved to DB) and opens the Estimated Bill PDF viewer
    const handlePrintEstimated = async () => {
        if (!validateSelection()) return;

        let activePreview = preview;
        if (!activePreview) {
            setPreparingPrint(true);
            try {
                activePreview = await previewCustomBill(selectedCustomerId, fromDate, toDate);
                setPreview(activePreview);
            } catch (error: any) {
                toast({
                    title: "Error",
                    description: error.response?.data?.message || "Failed to generate estimated bill",
                    variant: "destructive"
                });
                return;
            } finally {
                setPreparingPrint(false);
            }
        }

        if (!activePreview?.items?.length) {
            toast({
                title: "No Stock Found",
                description: "No stock found for this customer in the selected period.",
                variant: "destructive"
            });
            return;
        }

        setShowEstimatePdf(true);
    };

    const handleFinalize = async () => {
        if (!selectedCustomerId || !fromDate || !toDate) return;
        if (!window.confirm("Are you sure you want to finalize this bill? This action cannot be undone.")) return;

        setFinalizing(true);
        try {
            const bill = await finalizeCustomBill(selectedCustomerId, fromDate, toDate);
            toast({ title: "Bill Finalized", description: `Bill ${bill.billNumber} created successfully.` });
            router.push(`/dashboard/accounting/billing/${bill.id}`);
        } catch (error: any) {
            toast({
                title: "Error",
                description: error.response?.data?.message || "Failed to finalize bill",
                variant: "destructive"
            });
        } finally {
            setFinalizing(false);
        }
    };

    const selectedCustomer = customers.find(c => c.id === selectedCustomerId);

    // Match backend createBill GST & totals calculation for preview & estimated PDF
    const subTotal = preview?.totalAmount || 0;
    const transport = preview?.transportationCost || 0;
    const greenTax = preview?.greenTax || 0;
    const baseAmount = subTotal + transport + greenTax;

    const hasGst = company ? Boolean(company.gstin && company.gstin.trim() !== '') : true;
    const gstOnTransport = Boolean(hasGst && company?.gstOnTransportation);
    const gstRate = hasGst ? 18 : 0;
    const taxableAmount = subTotal + (gstOnTransport ? transport + greenTax : 0);

    const companyState = (company?.state || '').trim().toLowerCase();
    const customerState = (selectedCustomer?.officeState || '').trim().toLowerCase();
    const isIntraState = Boolean(companyState && customerState && companyState === customerState);

    let cgst = 0;
    let sgst = 0;
    let igst = 0;
    let gstType: string | null = null;
    if (hasGst) {
        if (isIntraState) {
            gstType = 'CGST_SGST';
            cgst = Math.round((taxableAmount * (gstRate / 2) / 100) * 100) / 100;
            sgst = Math.round((taxableAmount * (gstRate / 2) / 100) * 100) / 100;
        } else {
            gstType = 'IGST';
            igst = Math.round((taxableAmount * gstRate / 100) * 100) / 100;
        }
    }
    const gstAmount = Math.round((cgst + sgst + igst) * 100) / 100;
    const grandTotal = Math.round((baseAmount + gstAmount) * 100) / 100;

    const estimatedBill = useMemo(() => {
        if (!preview || !selectedCustomer) return null;
        return {
            billNumber: 'ESTIMATE',
            dateFrom: preview.period?.start || fromDate,
            dateTo: preview.period?.end || toDate,
            customer: selectedCustomer,
            totalAmount: subTotal,
            taxableAmount,
            transportationCost: transport,
            transportationCount: preview.transportationCount || 0,
            greenTax,
            greenTaxCount: preview.greenTaxCount || 0,
            gstType,
            gstRate,
            cgst,
            sgst,
            igst,
            grandTotal,
            items: (preview.items || []).map((item: any) => ({
                ...item,
                description: item.description || item.materialName || 'Rent for material',
                quantity: item.quantityDays ?? item.quantity ?? 0,
            })),
        };
    }, [preview, selectedCustomer, fromDate, toDate, subTotal, taxableAmount, transport, greenTax, gstType, gstRate, cgst, sgst, igst, grandTotal]);

    const logoUrl = company?.logo
        ? (company.logo.startsWith('http')
            ? company.logo
            : `${(process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:3001/api/v1').replace('/api/v1', '')}${company.logo}`)
        : null;

    return (
        <div className="space-y-6">
            <h2 className="text-xl font-bold tracking-tight">
                Customize Billing
            </h2>
            <p className="text-muted-foreground">
                Generate a bill for a specific customer with a custom date range.
            </p>

            {/* Form */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-6 rounded-lg border">
                <div className="space-y-2">
                    <Label htmlFor="customer">Customer</Label>
                    <Select value={selectedCustomerId} onValueChange={(v) => { setSelectedCustomerId(v); setPreview(null); }}>
                        <SelectTrigger id="customer">
                            <SelectValue placeholder="Select a customer" />
                        </SelectTrigger>
                        <SelectContent>
                            {customers.map((c) => (
                                <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                <div className="space-y-2">
                    <Label htmlFor="fromDate">From Date</Label>
                    <DatePicker
                        id="fromDate"
                        max={todayStr}
                        value={fromDate}
                        onChange={(e: any) => { setFromDate(e.target.value); setPreview(null); }}
                    />
                </div>
                <div className="space-y-2">
                    <Label htmlFor="toDate">To Date</Label>
                    <DatePicker
                        id="toDate"
                        max={todayStr}
                        value={toDate}
                        onChange={(e: any) => { setToDate(e.target.value); setPreview(null); }}
                    />
                </div>
            </div>

            {/* Preview & Print Estimated Buttons */}
            <div className="flex flex-wrap gap-3">
                <Button
                    onClick={handlePreview}
                    disabled={!selectedCustomerId || !fromDate || !toDate || previewing || preparingPrint}
                >
                    {previewing ? (
                        <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Generating Preview...</>
                    ) : (
                        <><Search className="mr-2 h-4 w-4" />Generate Preview</>
                    )}
                </Button>
                <Button
                    variant="outline"
                    onClick={handlePrintEstimated}
                    disabled={!selectedCustomerId || !fromDate || !toDate || previewing || preparingPrint}
                >
                    {preparingPrint ? (
                        <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Preparing PDF...</>
                    ) : (
                        <><Printer className="mr-2 h-4 w-4" />Print Estimated Bill</>
                    )}
                </Button>
            </div>

            {/* Preview Results */}
            {preview && (
                <div className="space-y-4">
                    {/* Customer Info Card */}
                    <div className="p-4 rounded-lg border">
                        <div className="flex justify-between items-start">
                            <div>
                                <h3 className="font-semibold text-lg">{selectedCustomer?.name}</h3>
                                {selectedCustomer?.relationType && selectedCustomer?.relationName && (
                                    <p className="text-sm text-muted-foreground">
                                        {selectedCustomer.relationType} {selectedCustomer.relationName}
                                    </p>
                                )}
                                <p className="text-sm text-muted-foreground">{formatCustomerAddress(selectedCustomer)}</p>
                            </div>
                            <div className="text-right text-sm">
                                <p><span className="text-muted-foreground">Period:</span> {format(new Date(fromDate), 'dd/MM/yyyy')} — {format(new Date(toDate), 'dd/MM/yyyy')}</p>
                            </div>
                        </div>
                    </div>

                    {/* Items Table */}
                    <div className="rounded-md border">
                        <Table>
                            <TableHeader>
                                <TableRow className="bg-muted/50">
                                    <TableHead>From Date</TableHead>
                                    <TableHead>To Date</TableHead>
                                    <TableHead>Particulars</TableHead>
                                    <TableHead>HSN/SAC</TableHead>
                                    <TableHead className="text-right">Balance</TableHead>
                                    <TableHead className="text-right">Days</TableHead>
                                    <TableHead className="text-right">No</TableHead>
                                    <TableHead className="text-right">Rate (₹)</TableHead>
                                    <TableHead className="text-right">Amount (₹)</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {preview.items?.length === 0 ? (
                                    <TableRow>
                                        <TableCell colSpan={9} className="h-20 text-center text-muted-foreground">
                                            No stock found for this customer in the selected period.
                                        </TableCell>
                                    </TableRow>
                                ) : (
                                    <>
                                        {preview.items?.map((item: any, index: number) => (
                                            <TableRow key={`${item.materialId}-${index}`} className="hover:bg-muted/50">
                                                <TableCell>{item.fromDate ? format(new Date(item.fromDate), 'dd/MM/yyyy') : ''}</TableCell>
                                                <TableCell>{item.toDate ? format(new Date(item.toDate), 'dd/MM/yyyy') : ''}</TableCell>
                                                <TableCell>{item.description || item.materialName}</TableCell>
                                                <TableCell>{item.hsn || item.sac || ''}</TableCell>
                                                <TableCell className="text-right tabular-nums">{item.balance || ''}</TableCell>
                                                <TableCell className="text-right tabular-nums">{item.days || ''}</TableCell>
                                                <TableCell className="text-right tabular-nums">{item.quantityDays?.toLocaleString() || item.quantity?.toLocaleString()}</TableCell>
                                                <TableCell className="text-right tabular-nums">{item.rate?.toFixed(2)}</TableCell>
                                                <TableCell className="text-right tabular-nums font-medium">
                                                    ₹{item.amount?.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                                </TableCell>
                                            </TableRow>
                                        ))}
                                        {/* Sub Total */}
                                        <TableRow className="border-t-2 border-primary/20">
                                            <TableCell colSpan={8} className="text-right font-semibold">Sub Total:</TableCell>
                                            <TableCell className="text-right font-semibold tabular-nums">
                                                ₹{subTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                            </TableCell>
                                        </TableRow>
                                        {/* GST */}
                                        <TableRow>
                                            <TableCell colSpan={8} className="text-right text-muted-foreground">GST @ {gstRate}%:</TableCell>
                                            <TableCell className="text-right tabular-nums text-muted-foreground">
                                                ₹{gstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                            </TableCell>
                                        </TableRow>
                                        {/* Grand Total */}
                                        <TableRow className="bg-primary/5">
                                            <TableCell colSpan={8} className="text-right font-bold text-lg">Grand Total:</TableCell>
                                            <TableCell className="text-right font-bold text-lg tabular-nums">
                                                ₹{grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                            </TableCell>
                                        </TableRow>
                                    </>
                                )}
                            </TableBody>
                        </Table>
                    </div>

                    {/* Action Buttons */}
                    {preview.items?.length > 0 && (
                        <div className="flex flex-wrap gap-3">
                            <Button
                                onClick={handleFinalize}
                                disabled={finalizing}
                            >
                                {finalizing ? (
                                    <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Finalizing...</>
                                ) : (
                                    <><FileText className="mr-2 h-4 w-4" />Finalize Bill</>
                                )}
                            </Button>
                            <Button
                                variant="outline"
                                onClick={handlePrintEstimated}
                                disabled={preparingPrint}
                            >
                                <Printer className="mr-2 h-4 w-4" />Print Estimated Bill
                            </Button>
                        </div>
                    )}
                </div>
            )}

            {/* Estimated Bill PDF Viewer Modal (never saved to database) */}
            <Dialog open={showEstimatePdf} onOpenChange={setShowEstimatePdf}>
                <DialogContent className="max-w-5xl w-[95vw] h-[90vh] flex flex-col p-4">
                    <DialogHeader className="shrink-0 pr-8">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <DialogTitle className="flex items-center gap-2">
                                <span>Estimated Bill Preview</span>
                                <span className="text-xs font-semibold px-2 py-0.5 rounded bg-red-100 text-red-700 border border-red-300">
                                    ESTIMATE ONLY — NOT SAVED
                                </span>
                            </DialogTitle>
                            {estimatedBill && (
                                <PDFDownloadLink
                                    document={<BillDocument bill={estimatedBill} company={company} logoUrl={logoUrl} isEstimated={true} />}
                                    fileName={`Estimated_Bill_${(selectedCustomer?.name || 'Customer').replace(/\s+/g, '_')}_${fromDate}_to_${toDate}.pdf`}
                                >
                                    {({ loading: pdfLoading }) => (
                                        <Button size="sm" variant="outline" disabled={pdfLoading}>
                                            {pdfLoading ? (
                                                <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Preparing...</>
                                            ) : (
                                                <><Download className="mr-2 h-4 w-4" />Download PDF to Share</>
                                            )}
                                        </Button>
                                    )}
                                </PDFDownloadLink>
                            )}
                        </div>
                    </DialogHeader>
                    <div className="flex-1 min-h-0 w-full rounded-md overflow-hidden border bg-gray-500">
                        {estimatedBill && (
                            <PDFViewer width="100%" height="100%" className="border-none" showToolbar={true}>
                                <BillDocument bill={estimatedBill} company={company} logoUrl={logoUrl} isEstimated={true} />
                            </PDFViewer>
                        )}
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
