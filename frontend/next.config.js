/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  webpack: (config, { isServer }) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      net: false,
      tls: false,
    };
    
    // Prevent xterm from being included in server bundle
    if (isServer) {
      config.resolve.alias = {
        ...config.resolve.alias,
        'xterm': false,
        'xterm-addon-fit': false,
        'xterm-addon-attach': false,
      };
    }
    
    return config;
  },
};

module.exports = nextConfig;

