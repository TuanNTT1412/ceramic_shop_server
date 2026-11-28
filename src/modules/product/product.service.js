const prisma = require("../../config/db")

// 1.Thêm 1 sản phẩm mới(kèm 1 phân loại và 1 ảnh ban đầu)
const createProduct = async (data) => {
    const { 
        name, 
        description, 
        categoryId, 
        isReturnable, 
        glbUrl, 
        usdzUrl, 
        arPlacement, 
        widthCm, 
        heightCm, 
        depthCm, 
        initialVariant 
    } = data

    // Kiểm tra danh mục tồn tại
    const category = await prisma.category.findUnique({
        where: { id: categoryId }
    })
    if (!category) {
        const error = new Error('Danh mục không tồn tại')
        error.status = 404
        throw error
    }

    // Thêm sản phẩm mới 
    const product = await prisma.product.create({
        data: {
            name,
            description,
            categoryId,
            isReturnable: isReturnable ?? false,
            glbUrl: glbUrl || null,
            usdzUrl: usdzUrl || null,
            arPlacement: arPlacement || 'floor',
            widthCm: widthCm ?? null,
            heightCm: heightCm ?? null,
            depthCm: depthCm ?? null,
            variants: {
                create: {
                    variantName: initialVariant.variantName,
                    price: initialVariant.price,
                    stockQuantity: initialVariant.stockQuantity ?? 0,
                    images: {
                        create: {
                            imageUrl: initialVariant.initialImage.imageUrl,
                            isPrimary: initialVariant.initialImage.isPrimary ?? true,
                            displayOrder: initialVariant.initialImage.displayOrder ?? 0
                        }
                    }
                }
            }
        }
    })

    return product
}

// 2.Cập nhật thông tin chung 1 sản phẩm
const updateProduct = async (id, data) => {
    const existing = await prisma.product.findUnique({ where: { id } })
    if (!existing) {
        const error = new Error('Không tìm thấy sản phẩm')
        error.status = 404
        throw error
    }

    if (data.categoryId) {
        const category = await prisma.category.findUnique({ where: { id: data.categoryId } })
        if (!category) {
            const error = new Error('Danh mục không tồn tại')
            error.status = 404
            throw error
        }
    }

    const updated = await prisma.product.update({
        where: { id },
        data,
        include: {
            category: { select: { id: true, name: true } },
            variants: {
                include: { images: true }
            }
        }
    })

    return updated
}

// 3.Thêm mới 1 phân loại cho sản phẩm đã có
const createVariant = async (productId, data) => {
    const product = await prisma.product.findUnique({ where: { id: productId } })
    if (!product) {
        const error = new Error('Không tìm thấy sản phẩm')
        error.status = 404
        throw error
    }

    const variantData = {
        productId,
        variantName: data.variantName,
        price: data.price,
        stockQuantity: data.stockQuantity ?? 0
    }

    if (data.initialImage) {
        variantData.images = {
            create: {
                imageUrl: data.initialImage.imageUrl,
                isPrimary: data.initialImage.isPrimary ?? false,
                displayOrder: data.initialImage.displayOrder ?? 0
            }
        }
    }

    const variant = await prisma.productVariant.create({
        data: variantData,
        include: { images: true }
    })

    return variant
}

// 4.Chỉnh sửa thông tin phân loại sản phẩm
const updateVariant = async (variantId, data) => {
    const existing = await prisma.productVariant.findUnique({ where: { id: variantId } })
    if (!existing) {
        const error = new Error('Không tìm thấy phân loại sản phẩm')
        error.status = 404
        throw error
    }

    const updated = await prisma.productVariant.update({
        where: { id: variantId },
        data,
        include: { images: true }
    })

    return updated
}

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
            usdzUrl: true,
            arPlacement: true,
            widthCm: true,
            heightCm: true,
            depthCm: true,
            category: {
                select: { id: true, name: true }
            },
            variants: {
                select: {
                    id: true,
                    variantName: true,
                    price: true,
                    stockQuantity: true,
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
        ...product,
        glbUrl: product.glbUrl || null,
        usdzUrl: product.usdzUrl || null,
        webarUrl: process.env.WEBAR_BASE_URL || null,
        arPlacement: product.arPlacement || 'floor',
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
                category: {
                    select: { id: true, name: true }
                },
                variants: {
                    include: {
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
            ...p,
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
    getProductsForAdmin
}
