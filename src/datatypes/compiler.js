/* eslint-disable */
const [Read, Write, SizeOf] = [{}, {}, {}]

/**
 * Encapsulated data with length prefix, which counts itself
 */
Read.encapsulated = ['parametrizable', (compiler, { lengthType, type }) => {
  return compiler.wrapCode(`
  const payloadSize = ${compiler.callType(lengthType, 'offset')}
  const { value, size } = ctx.${type}(buffer, offset + payloadSize.size)
  return { value, size: size + payloadSize.size }
`.trim())
}]
Write.encapsulated = ['parametrizable', (compiler, { lengthType, type }) => {
  return compiler.wrapCode(`
  const start = (ctx.${lengthType})(0, buffer, offset)
  const end = (ctx.${type})(value, buffer, start)
  ctx.${lengthType}(end - offset, buffer, offset)

  return end
`.trim())
}]
SizeOf.encapsulated = ['parametrizable', (compiler, { lengthType, type }) => {
  return compiler.wrapCode(`
    const payloadSize = (ctx.${type})(value)
    return (ctx.${lengthType})(payloadSize) + payloadSize
`.trim())
}]


module.exports = { Read, Write, SizeOf }
