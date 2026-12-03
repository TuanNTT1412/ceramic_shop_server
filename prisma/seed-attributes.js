const { PrismaClient } = require('@prisma/client');
const { catalog } = require('./attribute-catalog');

async function seedAttributes(prisma) {
  return prisma.$transaction(async (tx) => {
    const types = catalog.map(({ values, ...type }) => type);
    const { count: createdTypes } = await tx.attributeType.createMany({ data: types, skipDuplicates: true });
    const storedTypes = await tx.attributeType.findMany({
      where: { code: { in: types.map(type => type.code) } },
    });
    const byCode = new Map(storedTypes.map(type => [type.code, type]));
    const values = catalog.flatMap(({ code, displayName, scope, cardinality, isRequired, values }) => {
      const stored = byCode.get(code);
      if (!stored || stored.displayName !== displayName || stored.scope !== scope
          || stored.cardinality !== cardinality || stored.isRequired !== isRequired) {
        throw new Error(`AttributeType definition differs for ${code}`);
      }
      return values.map(value => ({ ...value, attributeTypeId: stored.id, scope, cardinality }));
    });
    const { count: createdValues } = await tx.attributeValue.createMany({ data: values, skipDuplicates: true });
    return { createdTypes, createdValues, catalogTypes: types.length, catalogValues: values.length };
  });
}

if (require.main === module) {
  const prisma = new PrismaClient();
  seedAttributes(prisma)
    .then(result => console.log(JSON.stringify(result)))
    .catch(error => {
      console.error(`Attribute seed failed (${error.code || error.name}).`);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}

module.exports = { seedAttributes };
