const prisma = require('../../config/db');
const { recordCatalogChange } = require('../product/product-outbox');

const createCategory = async (data) => {
    try {
        return await prisma.$transaction(async tx => {
            const category = await tx.category.create({ data });
            await recordCatalogChange(tx, 'category', category.id);
            return category;
        });
    } catch (error) {
        if (error.code === 'P2002') throw Object.assign(new Error('Tên danh mục đã tồn tại'), { status: 409 });
        throw error;
    }
};

// 2. Get all categories
const getCategories = async () => {
    return await prisma.category.findMany({
        orderBy: { createdAt: 'desc' },
        include: {
            _count: {
                select: { products: true }
            }
        }
    });
}

// 3. Get a category by ID
const getCategoryDetail = async (id) => {
    const category = await prisma.category.findUnique({
        where: { id },
        include: {
            _count: {
                select: { products: true }
            }
        }
    });
    if (!category) {
        const error = new Error('Danh mục không tồn tại');
        error.status = 404;
        throw error;
    }
    return category;
};

async function lockCategory(tx, id) {
    const [category] = await tx.$queryRaw`SELECT id, name FROM "Category" WHERE id = ${id} FOR UPDATE`;
    if (!category) throw Object.assign(new Error('Danh mục không tồn tại'), { status: 404 });
    return category;
}

// 4. Update a category by ID
const updateCategory = (id, data) => prisma.$transaction(async tx => {
    const before = await lockCategory(tx, id);
    const category = await tx.category.update({ where: { id }, data });
    if (category.name !== before.name) await recordCatalogChange(tx, 'category', id);
    return category;
});

// 5. Delete a category by ID with Referential Integrity Constraint
const deleteCategory = (id) => prisma.$transaction(async tx => {
    const category = await lockCategory(tx, id);
    const productsCount = await tx.product.count({ where: { categoryId: id } });
    if (productsCount > 0) {
        const error = new Error(
            `Không thể xóa danh mục "${category.name}" vì đang có ${productsCount} sản phẩm liên kết. Vui lòng chuyển hoặc xóa sản phẩm trước.`
        );
        error.status = 400;
        throw error;
    }
    const deleted = await tx.category.delete({ where: { id } });
    await recordCatalogChange(tx, 'category', id);
    return deleted;
});
module.exports = { createCategory, getCategories, getCategoryDetail, updateCategory, deleteCategory };
