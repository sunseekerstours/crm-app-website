/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: '**' },
      { protocol: 'http', hostname: '**' },
    ],
  },
  async redirects() {
    return [
      {
        source: '/trip/:slug',
        destination: '/tours/:slug',
        permanent: true,
      },
      {
        source: '/trip/:slug/',
        destination: '/tours/:slug',
        permanent: true,
      },
      {
        source: '/trips',
        destination: '/tours',
        permanent: true,
      },
      {
        source: '/trip-type/:slug*',
        destination: '/tours',
        permanent: true,
      },
      {
        source: '/destination/:slug*',
        destination: '/destinations',
        permanent: true,
      },
      {
        source: '/about-us',
        destination: '/about',
        permanent: true,
      },
      {
        source: '/contact-us',
        destination: '/contact',
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
