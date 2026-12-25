#!/usr/bin/env node

/**
 * Convert song.source.js to song.ajv-build.json
 */

const fs = require('fs');
const path = require('path');

function convertType(typeValue) {
  // Handle array of multiple types (oneOf)
  if (Array.isArray(typeValue) && typeValue.length > 1) {
    const options = typeValue.map(t => {
      if (Array.isArray(t)) {
        // [Number] means array of numbers
        return {
          type: 'array',
          items: { type: getSimpleType(t[0]) },
          minItems: 1
        };
      }
      return { type: getSimpleType(t) };
    });
    return { oneOf: options };
  }
  
  // Handle array type [String], [Number], etc.
  if (Array.isArray(typeValue) && typeValue.length === 1) {
    const itemType = typeValue[0];
    // Check if it's a schema object (not a primitive type constructor)
    if (typeof itemType === 'object' && itemType !== null && !itemType.name) {
      // Array of schema objects: type: [SchemaObject]
      return {
        type: 'array',
        items: convertObjectSchema(itemType)
      };
    }
    // Simple array: [String], [Number]
    return {
      type: 'array',
      items: { type: getSimpleType(itemType) }
    };
  }
  
  // Handle schema object reference
  if (typeof typeValue === 'object' && typeValue !== null && !typeValue.name) {
    return convertObjectSchema(typeValue);
  }
  
  // Simple type
  return { type: getSimpleType(typeValue) };
}

function getSimpleType(type) {
  const typeMap = {
    String: 'string',
    Number: 'number',
    Boolean: 'boolean',
    Object: 'object',
    Array: 'array'
  };
  
  const typeName = type?.name || type;
  return typeMap[typeName] || 'string';
}

function convertObjectSchema(schema) {
  const result = {
    type: 'object',
    properties: {},
    required: []
  };
  
  for (const [key, fieldDef] of Object.entries(schema)) {
    if (fieldDef.required) {
      result.required.push(key);
    }
    
    const propSchema = {};

    // Add description
    if (fieldDef.description) {
      propSchema.description = fieldDef.description;
    }
    
    // Add enum
    if (fieldDef.enum) {
      propSchema.enum = fieldDef.enum;
    }

    // Handle type
    if (fieldDef.type) {
      const typeResult = convertType(fieldDef.type);
      Object.assign(propSchema, typeResult);
    }

    // Add pattern for strings
    if (fieldDef.pattern && propSchema.type === 'string') {
      propSchema.pattern = fieldDef.pattern;
    }

    // Add minItems for arrays
    // Use !== undefined to handle zero (0 is falsy but valid)
    if (fieldDef.minItems !== undefined) {
      if (propSchema.type === 'array') {
        propSchema.minItems = fieldDef.minItems;
      }
    }
    
    result.properties[key] = propSchema;
  }
  
  if (result.required.length === 0) {
    delete result.required;
  }
  
  result.additionalProperties = false;
  
  return result;
}

function convertSourceToJsonSchema(sourceSchema, meta = {}) {
  const {
    $id = 'https://example.com/songbook.schema.json',
    title = 'Song',
    description = 'Schema for song JSON format'
  } = meta;

  const jsonSchema = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id,
    title,
    description,
    type: 'object',
    required: [],
    properties: {}
  };
  
  // Process fields
  for (const [fieldName, fieldDef] of Object.entries(sourceSchema)) {
    // Skip custom_rules - handle separately
    if (fieldName === 'custom_rules') {
      continue;
    }
    
    // Check if field is required at root level
    if (fieldDef.required) {
      jsonSchema.required.push(fieldName);
    }
    
    // Convert the field
    const propSchema = {};
    
    if (fieldDef.type) {
      const typeResult = convertType(fieldDef.type);
      Object.assign(propSchema, typeResult);
    }
    
    // Add description
    if (fieldDef.description) {
      propSchema.description = fieldDef.description;
    }
    
    // Add minItems for arrays
    if (fieldDef.minItems && propSchema.type === 'array') {
      propSchema.minItems = fieldDef.minItems;
    }
    
    jsonSchema.properties[fieldName] = propSchema;
  }
  
  // Handle custom_rules
  if (sourceSchema.custom_rules) {
    // Merge custom_rules into root level
    Object.assign(jsonSchema, sourceSchema.custom_rules);
  }
  
  jsonSchema.additionalProperties = false;
  
  return jsonSchema;
}

// Schemas to build
const SCHEMAS = [
  {
    source: 'song.source.js',
    output: 'song.ajv-build.json',
    meta: {
      $id: 'https://example.com/songbook.schema.json',
      title: 'Song',
      description: 'Schema for song JSON format'
    }
  },
  {
    source: 'page.source.js',
    output: 'page.ajv-build.json',
    meta: {
      $id: 'https://example.com/page.schema.json',
      title: 'Page',
      description: 'Schema for page JSON format'
    }
  }
];

function buildSchema({ source, output, meta }) {
  const sourcePath = path.join(__dirname, source);
  const outputPath = path.join(__dirname, output);

  console.log('📖 Reading source schema from:', sourcePath);

  // Clear require cache to get fresh version
  delete require.cache[require.resolve(sourcePath)];

  // Load the source schema
  const sourceSchema = require(sourcePath);

  console.log('🔄 Converting to JSON Schema...');

  // Convert to JSON Schema
  const jsonSchema = convertSourceToJsonSchema(sourceSchema, meta);

  // Write to file
  fs.writeFileSync(
    outputPath,
    JSON.stringify(jsonSchema, null, 2),
    'utf8'
  );

  console.log('✅ JSON Schema generated:', outputPath);
  console.log('\n📊 Schema summary:');
  console.log(`   - Required fields: ${jsonSchema.required.length}`);
  console.log(`   - Total properties: ${Object.keys(jsonSchema.properties).length}`);
  console.log(`   - Custom rules: ${jsonSchema.anyOf ? 'anyOf validation present' : 'none'}`);
}

// Main execution
function main() {
  SCHEMAS.forEach((schema, index) => {
    if (index > 0) console.log();
    buildSchema(schema);
  });
}

if (require.main === module) {
  main();
}

module.exports = { convertSourceToJsonSchema };
