export default {
  output: 'export', // Required since the test server only serves static files
  basePath: '/tests/assets/test-builds/frameworks/nextjs',
  distDir: '../../../../tests/assets/test-builds/frameworks/nextjs',
  images: { unoptimized: true },
  experimental: {
    agentUpgrade:
      process.env.DISABLE_NEXT_UPGRADE_CHECK === 'true' ? false : 'security'
  }
}
