#!/usr/bin/env node

const { build } = require('../lib/build');

// When run as a CLI, use the current working directory
try {
    build();
} catch (error) {
    // build() has already printed the error
    process.exit(1);
}
