import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAgreementDto } from './dto/create-agreement.dto';
import { UpdateAgreementDto } from './dto/update-agreement.dto';

@Injectable()
export class AgreementsService {
    constructor(private prisma: PrismaService) { }

    private async generateNextAgreementId(): Promise<string> {
        const existingAgreements = await this.prisma.agreement.findMany({
            select: { agreementId: true },
        });

        let maxNumber = 0;
        for (const a of existingAgreements) {
            const match = a.agreementId?.match(/^AGRMT-(\d+)$/);
            if (match) {
                const num = parseInt(match[1], 10);
                if (!isNaN(num) && num > maxNumber) {
                    maxNumber = num;
                }
            }
        }

        return `AGRMT-${String(maxNumber + 1).padStart(6, '0')}`;
    }

    private isAgreementIdUniqueViolation(error: any): boolean {
        if (error?.code !== 'P2002') return false;
        const target = error?.meta?.target;
        if (Array.isArray(target)) {
            return target.includes('agreement_id') || target.includes('agreementId');
        }
        if (typeof target === 'string') {
            return target.includes('agreement_id') || target.includes('agreementId');
        }
        return true;
    }

    async create(createAgreementDto: CreateAgreementDto) {
        const { items, ...agreementData } = createAgreementDto;
        const maxAttempts = 5;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            const agreementId = await this.generateNextAgreementId();

            try {
                return await this.prisma.agreement.create({
                    data: {
                        ...agreementData,
                        agreementId,
                        items: {
                            create: items,
                        },
                    },
                    include: {
                        items: {
                            include: {
                                material: true
                            }
                        },
                        customer: true,
                    },
                });
            } catch (error: any) {
                if (this.isAgreementIdUniqueViolation(error) && attempt < maxAttempts) {
                    continue;
                }
                throw error;
            }
        }
    }

    findAll(status?: string) {
        return this.prisma.agreement.findMany({
            where: status ? { status } : {},
            include: {
                customer: true,
                items: {
                    include: {
                        material: true,
                    },
                },
            },
            orderBy: {
                createdAt: 'desc',
            },
        });
    }

    async findOne(id: string) {
        const agreement = await this.prisma.agreement.findUnique({
            where: { id },
            include: {
                items: {
                    include: {
                        material: true,
                    },
                },
                customer: true,
            },
        });

        if (!agreement) {
            throw new NotFoundException(`Agreement with ID ${id} not found`);
        }

        return agreement;
    }

    async update(id: string, updateAgreementDto: UpdateAgreementDto) {
        const { items, ...agreementData } = updateAgreementDto;

        // Transactional update
        return this.prisma.$transaction(async (prisma) => {
            // 1. Update basic fields
            await prisma.agreement.update({
                where: { id },
                data: agreementData,
            });

            // 2. Handle items if provided
            if (items) {
                // Delete existing items
                await prisma.agreementItem.deleteMany({
                    where: { agreementId: id },
                });

                // Create new items
                // Since we deleted all, just create new ones linked to this ID
                // Note: Prisma update doesn't support 'createMany' nested inside update cleanly for complex cases usually, 
                // but 'deleteMany' + 'create' is a common pattern for replacing lists.
                // Actually, we can use `items: { deleteMany: {}, create: items }` inside the update query, 
                // but explicit transaction is clearer.

                await prisma.agreementItem.createMany({
                    data: items.map(item => ({
                        ...item,
                        agreementId: id
                    }))
                });
            }

            // Return refreshed data
            return prisma.agreement.findUnique({
                where: { id },
                include: {
                    items: {
                        include: {
                            material: true,
                        },
                    },
                    customer: true,
                },
            });
        });
    }

    async remove(id: string) {
        return this.prisma.agreement.delete({
            where: { id },
        });
    }
}
