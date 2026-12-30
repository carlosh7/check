// Configuración alternativa, para `jest --config config/jest.config.js`. La que jest lee por defecto
// es la sección "jest" de package.json; el arranque y el borrado global son los mismos en las dos
// (v12.44.859: sin ellos la suite muere sin .env y corre sobre data/ del repositorio).
const pkg = require('../package.json');

module.exports = {
    testEnvironment: 'node',
    testMatch: ['**/tests/**/*.test.js'],
    setupFiles: pkg.jest.setupFiles,
    globalTeardown: pkg.jest.globalTeardown,
    moduleNameMapper: {
        '^uuid$': require.resolve('uuid')
    },
    transformIgnorePatterns: [
        'node_modules/(?!(uuid)/)'
    ],
    testPathIgnorePatterns: [
        '/node_modules/'
    ]
};
