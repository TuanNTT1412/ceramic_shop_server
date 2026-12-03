const prisma = require("../../config/db")
const { randomUUID } = require('node:crypto')
const { prepareAssignments, applyAssignments, selectAssignments, withAttributes } = require('../attribute/attribute.service')
const { allocateProductVersion, recordProductChange } = require('./product-outbox')

const variantInclude = { images: true, attributeAssignments: selectAssignments() }
const productInclude = {
    category: { select: { id: true, name: true } },
    variants: { include: variantInclude },
    attributeAssignments: selectAssignments()
}

function notFound(message) {
    return Object.assign(new Error(message), { status: 404 })
}

async function requireCategory(tx, id) {
    if (!await tx.category.findUnique({ where: { id }, select: { id: true } })) {
        throw notFound('Danh mục không tồn tại')
    }
}

async function requireProduct(tx, id) {
    const product = await tx.product.findUnique({ where: { id } })
    if (!product) throw notFound('Không tìm thấy sản phẩm')
    return product
}

function variantData({ variantName, price, stockQuantity, initialImage }, primaryDefault = false) {
    return {
        variantName, price, stockQuantity: stockQuantity ?? 0,
        ...(initialImage ? { images: { create: {
            ...initialImage,
            isPrimary: initialImage.isPrimary ?? primaryDefault,
            displayOrder: initialImage.displayOrder ?? 0
        } } } : {})
    }
}

const createProduct = async ({ attributes, initialVariant, ...data }) => prisma.$transaction(async tx => {
    await requireCategory(tx, data.categoryId)
    const productGroups = await prepareAssignments(tx, 'PRODUCT', attributes, { creating: true })
    const variantGroups = await prepareAssignments(tx, 'VARIANT', initialVariant.attributes, { creating: true })
    const productId = randomUUID()
    const variantId = randomUUID()
    const version = await allocateProductVersion(tx, productId)
    await tx.product.create({
        data: {
            ...data, id: productId,
            glbUrl: data.glbUrl || null,
            aiProductCode: data.aiProductCode || null,
            variants: { create: { ...variantData(initialVariant, true), id: variantId } }
        }
    })
    await applyAssignments(tx, 'PRODUCT', productId, productGroups)
    await applyAssignments(tx, 'VARIANT', variantId, variantGroups)
    await recordProductChange(tx, productId, version)
    return withAttributes(await tx.product.findUniqueOrThrow({
        where: { id: productId },
        include: { attributeAssignments: selectAssignments(), variants: { include: variantInclude } }
    }))
})

const updateProduct = async (id, { attributes, ...data }) => prisma.$transaction(async tx => {
    const groups = await prepareAssignments(tx, 'PRODUCT', attributes)
    const version = await allocateProductVersion(tx, id)
    const current = await requireProduct(tx, id)
    if (data.categoryId) await requireCategory(tx, data.categoryId)
    const attributesChanged = await applyAssignments(tx, 'PRODUCT', id, groups)
    const updated = await tx.product.update({ where: { id }, data, include: productInclude })
    if (attributesChanged || Object.keys(data).some(key => current[key] !== updated[key])) {
        await recordProductChange(tx, id, version)
    }
    return withAttributes(updated)
})

const createVariant = async (productId, data) => prisma.$transaction(async tx => {
    const groups = await prepareAssignments(tx, 'VARIANT', data.attributes, { creating: true })
    const version = await allocateProductVersion(tx, productId)
    await requireProduct(tx, productId)
    const { id } = await tx.productVariant.create({ data: { ...variantData(data), productId } })
    await applyAssignments(tx, 'VARIANT', id, groups)
    await recordProductChange(tx, productId, version)
    return withAttributes(await tx.productVariant.findUniqueOrThrow({ where: { id }, include: variantInclude }))
})

const updateVariant = async (variantId, { attributes, ...data }) => prisma.$transaction(async tx => {
    const current = await tx.productVariant.findUnique({ where: { id: variantId } })
    if (!current) throw notFound('Không tìm thấy phân loại sản phẩm')
    const groups = await prepareAssignments(tx, 'VARIANT', attributes)
    const version = groups.length || data.variantName !== undefined
        ? await allocateProductVersion(tx, current.productId) : null
    const before = version === null ? current : await tx.productVariant.findUniqueOrThrow({ where: { id: variantId } })
    const attributesChanged = await applyAssignments(tx, 'VARIANT', variantId, groups)
    const updated = await tx.productVariant.update({ where: { id: variantId }, data, include: variantInclude })
    if (attributesChanged || (data.variantName !== undefined && before.variantName !== updated.variantName)) {
        await recordProductChange(tx, current.productId, version)
    }
    return withAttributes(updated)
})

// 5.Thêm mới ảnh cho phân loại sản phẩm
const createVariantImage = async (variantId, data) => {
    const variant = await prisma.productVariant.findUnique({ where: { id: variantId } })
    if (!variant) {
        const error = new Error('Không tìm thấy phân loại sản phẩm')
        error.status = 404
        throw error
    }

    // Nếu ảnh mới là ảnh chính, cập nhật các ảnh khác cùng variant này về false
    if (data.isPrimary) {
        await prisma.variantImage.updateMany({
            where: { variantId },
            data: { isPrimary: false }
        })
    }

    const newImage = await prisma.variantImage.create({
        data: {
            variantId,
            imageUrl: data.imageUrl,
            isPrimary: data.isPrimary ?? false,
            displayOrder: data.displayOrder ?? 0
        }
    })

    return newImage
}

// 6.Thay thế ảnh cho phân loại
const updateVariantImage = async (imageId, data) => {
    const existing = await prisma.variantImage.findUnique({ where: { id: imageId } })
    if (!existing) {
        const error = new Error('Không tìm thấy hình ảnh')
        error.status = 404
        throw error
    }

    // Nếu cập nhật thành ảnh chính, chuyển các ảnh khác cùng variant về false
    if (data.isPrimary) {
        await prisma.variantImage.updateMany({
            where: { variantId: existing.variantId },
            data: { isPrimary: false }
        })
    }

    const updated = await prisma.variantImage.update({
        where: { id: imageId },
        data
    })

    return updated
}

// 7.Dành cho khách hàng: Chỉ xem sản phẩm đang kinh doanh
const getProducts = async (query) => {
    const { search, categoryId } = query
    const page = Math.max(1, parseInt(query.page, 10) || 1)
    const limit = Math.max(1, parseInt(query.limit, 10) || 10)
    const skip = (page - 1) * limit

    const where = {
        isActive: true
    }

    // Tìm kiếm theo tên hoặc mã sản phẩm 
    if (search && search.trim() !== '') {
        where.OR = [
            { name: { contains: search.trim(), mode: 'insensitive' } },
            { id: { equals: search.trim() } }
        ]
    }

    // Lọc theo danh mục
    if (categoryId && categoryId.trim() !== '') {
        where.categoryId = categoryId.trim()
    }

    const [total, products] = await Promise.all([
        prisma.product.count({ where }),
        prisma.product.findMany({
            where,
            skip,
            take: limit,
            include: {
                category: {
                    select: { id: true, name: true }
                },
                variants: {
                    include: {
                        images: {
                            where: { isPrimary: true },
                            take: 1
                        }
                    }
                }
            },
            orderBy: { createdAt: 'desc' }
        })
    ])

    return {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        products: products.map(p => ({
            ...p,
            has3D: Boolean(p.glbUrl)
        }))
    }
}

const getProductDetail = async (productId) => {
    const product = await prisma.product.findFirst({
        where: { 
            id: productId,
            isActive: true
         },

         select: {
            id: true,
            name: true,
            description: true,
            isReturnable: true,
            glbUrl: true,
            aiProductCode: true,
            widthCm: true,
            heightCm: true,
            depthCm: true,
            attributeAssignments: selectAssignments(true),
            category: {
                select: { id: true, name: true }
            },
            variants: {
                select: {
                    id: true,
                    variantName: true,
                    price: true,
                    stockQuantity: true,
                    attributeAssignments: selectAssignments(true),
                    images: {
                        select: {
                            id: true,
                            imageUrl: true,
                            isPrimary: true,
                        },
                        orderBy: { displayOrder: 'asc' }
                    }
                }
            }
        }
    }); 

    if (!product) {
        const error = new Error('Không tìm thấy sản phẩm hoặc sản phẩm không còn kinh doanh')
        error.status = 404
        throw error;
    }

    // 1. Thống kê đánh giá thực tế của sản phẩm
    const reviewStats = await prisma.review.aggregate({
        where: { productId },
        _count: { id: true },
        _avg: { rating: true }
    });

    // 2. Thống kê tổng số lượng đã bán từ các đơn hàng hoàn thành (COMPLETED)
    const soldStats = await prisma.orderDetail.aggregate({
        where: {
            productId,
            order: {
                orderStatus: 'COMPLETED'
            }
        },
        _sum: {
            quantity: true
        }
    });

    return {
        ...withAttributes(product),
        glbUrl: product.glbUrl || null,
        aiProductCode: product.aiProductCode || null,
        webarUrl: process.env.WEBAR_BASE_URL || null,
        dimensions: (product.widthCm && product.heightCm)
            ? {
                width: product.widthCm,
                height: product.heightCm,
                depth: product.depthCm || product.widthCm,
            }
            : null,
        has3D: Boolean(product.glbUrl),
        reviewsCount: reviewStats._count?.id || 0,
        rating: reviewStats._avg?.rating ? Number(reviewStats._avg.rating.toFixed(1)) : 0,
        soldCount: soldStats._sum?.quantity || 0
    };
};
const getVariantDetail = async (variantId) => {
    const variant = await prisma.productVariant.findFirst({
        where: { id: variantId, product: { isActive: true } },
        include: {
            images: { orderBy: { displayOrder: 'asc' } },
            attributeAssignments: selectAssignments(true)
        }
    })
    if (!variant) throw notFound('Không tìm thấy phân loại sản phẩm đang kinh doanh')
    return withAttributes(variant)
}
// 8.Dành cho admin và staff: Xem tất cả sản phẩm 
const getProductsForAdmin = async (query) => {
    const { search, categoryId, isActive } = query
    const page = Math.max(1, parseInt(query.page, 10) || 1)
    const limit = Math.max(1, parseInt(query.limit, 10) || 10)
    const skip = (page - 1) * limit

    const where = {}

    // Tìm kiếm theo tên hoặc mã sản phẩm 
    if (search && search.trim() !== '') {
        where.OR = [
            { name: { contains: search.trim(), mode: 'insensitive' } },
            { id: { equals: search.trim() } }
        ]
    }

    // Lọc theo danh mục
    if (categoryId && categoryId.trim() !== '') {
        where.categoryId = categoryId.trim()
    }

    // Admin có thể chọn lọc theo trạng thái hoặc bỏ trống để xem tất cả
    if (isActive !== undefined && isActive !== '') {
        where.isActive = isActive === 'true' || isActive === true
    }

    const [total, products] = await Promise.all([
        prisma.product.count({ where }),
        prisma.product.findMany({
            where,
            skip,
            take: limit,
            include: {
                attributeAssignments: selectAssignments(),
                category: {
                    select: { id: true, name: true }
                },
                variants: {
                    include: {
                        attributeAssignments: selectAssignments(),
                        images: {
                            orderBy: { displayOrder: 'asc' }
                        }
                    }
                }
            },
            orderBy: { createdAt: 'desc' }
        })
    ])

    return {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        products: products.map(p => ({
            ...withAttributes(p),
            has3D: Boolean(p.glbUrl)
        }))
    }
}

module.exports = {
    createProduct,
    updateProduct,
    createVariant,
    updateVariant,
    createVariantImage,
    updateVariantImage,
    getProducts,
    getProductDetail,
    getVariantDetail,
    getProductsForAdmin
}
