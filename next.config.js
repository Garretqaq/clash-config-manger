/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // 启用 standalone 输出，用于 Docker 部署优化
  output: 'standalone',
  experimental: {
    // 启动钩子：拉起 Mihomo 代理运行时
    instrumentationHook: true,
  },
  webpack: (config, { nextRuntime, webpack }) => {
    // instrumentation.ts 会被 edge 和 node 两套运行时各编译一次。
    // 它内部动态引入的代理运行时只用 Node 能力，edge 那份永远不会执行（register 里有运行时判断），
    // 但打包时仍要求模块可解析；这里把 Node 内置模块在 edge 下替换为空实现，避免构建报 Module not found。
    if (nextRuntime === 'edge') {
      const builtins = require('module').builtinModules
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(/^node:/, (resource) => {
          resource.request = resource.request.replace(/^node:/, '')
        })
      )
      config.resolve.alias = {
        ...config.resolve.alias,
        ...Object.fromEntries(builtins.map((name) => [name, false])),
      }
    }
    return config
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
