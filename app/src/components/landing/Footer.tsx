"use client";
import { motion } from "framer-motion";
import Link from "next/link";
import { AppIcon } from "@/components/shared/AppIcon";
import { IconsCredit } from "@/components/shared/IconsCredit";
import WaitlistSection from "./WaitlistSection";
const footerFriezeVideo = "/assets/footer-frieze.mp4";
const logoBlack = "/assets/logo-black.svg";

// Read once at module scope, not during render: the clock is an impure input
// inside a component, and this only needs to be right per deployment. Every
// deploy refreshes it, so the notice cannot silently rot the way a literal did.
const COPYRIGHT_YEAR = new Date().getFullYear();

const Footer = () => {
  const protocolLinks = [
    { label: "The Protocol", href: "/protocol" },
    { label: "How It Works", href: "/how-it-works" },
    { label: "The Reinsurance Market", href: "/market" },
    { label: "For Reinsurers", href: "/reinsurers" },
    { label: "For Syndicates", href: "/syndicates" },
    { label: "For Liquidity Providers", href: "/liquidity-providers" },
  ];

  const resourceLinks = [
    { label: "Learn", href: "/learn" },
    { label: "FAQ", href: "/faq" },
    { label: "Documentation", href: "/docs" },
    { label: "Insights", href: "/blog" },
    { label: "Steps for each participant", href: "/app/start" },
    { label: "Apply for access", href: "/app/apply" },
    { label: "Contact", href: "/app/contact" },
  ];

  const legalLinks = [
    { label: "Terms of Service", href: "/terms" },
    { label: "Privacy Policy", href: "/privacy" },
    { label: "Cookie Policy", href: "/privacy#cookies" },
    // Points at the risk section of the published Terms, not at the draft in
    // the repository: a public "Risk Disclaimer" must not resolve to a document
    // stamped "DRAFT — not legal advice".
    { label: "Risk Disclaimer", href: "/terms#risk" },
  ];

  const socialLinks = [
    { icon: "x" as const, href: "https://x.com/NextBlockRWA", label: "X" },
    { icon: "linkedin" as const, href: "https://www.linkedin.com/company/next-block", label: "LinkedIn" },
    { icon: "mail" as const, href: "mailto:info@nextblock.finance", label: "Email" },
  ];

  const linkStyle = {
    fontSize: '14px',
    color: '#4B5263',
    transition: 'color 0.2s ease',
  };

  const headerStyle = {
    fontSize: '12px',
    fontWeight: 500,
    letterSpacing: '0.1em',
    textTransform: 'uppercase' as const,
    color: '#545B6B',
    marginBottom: '20px',
  };

  return (
    <div data-track-section="footer" className="relative">
      {/* Waitlist Section */}
      <div className="relative z-10">
        <WaitlistSection />
      </div>
      
      {/* Footer content */}
      <motion.footer
        initial={{ opacity: 0 }}
        whileInView={{ opacity: 1 }}
        viewport={{ once: true }}
      >
        {/* Decorative frieze at top */}
        <div className="relative w-full overflow-hidden">
          <video
            src={footerFriezeVideo}
            autoPlay
            loop
            muted
            playsInline
            aria-hidden="true"
            style={{
              width: '100%',
              height: 'auto',
              display: 'block',
            }}
          />
        </div>
        {/* ROW 1 - Main footer content */}
        <div 
          className="mx-auto"
          style={{ 
            maxWidth: '1200px', 
            padding: '80px 40px 48px 40px',
          }}
        >
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-12 lg:gap-8">
            {/* Column 1 - Brand */}
            <div className="lg:col-span-1">
              <Link href="/" aria-label="NextBlock home" className="inline-block mb-4">
                <img 
                  src={logoBlack} 
                  alt="NextBlock" 
                  style={{ height: '100px', width: 'auto' }}
                />
              </Link>
              <p 
                className="mb-6"
                style={{ 
                  fontSize: '14px', 
                  color: '#4B5263',
                  lineHeight: 1.6,
                }}
              >
                The Universal Marketplace for Insurance-Linked Assets
              </p>
              <div className="flex items-center gap-4">
                {socialLinks.map((social) => (
                  <a
                    key={social.label}
                    href={social.href}
                    aria-label={social.label}
                    className="opacity-60 transition-opacity duration-200 hover:opacity-100"
                  >
                    <AppIcon name={social.icon} size={22} />
                  </a>
                ))}
              </div>
            </div>

            {/* Column 2 - Protocol */}
            <div>
              <h4 style={headerStyle}>Protocol</h4>
              <ul className="space-y-3">
                {protocolLinks.map((link) => (
                  <li key={link.label}>
                    <a
                      href={link.href}
                      style={linkStyle}
                      className="hover:text-foreground"
                      onMouseEnter={(e) => e.currentTarget.style.color = '#0F1218'}
                      onMouseLeave={(e) => e.currentTarget.style.color = '#4B5263'}
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>

            {/* Column 3 - Resources */}
            <div>
              <h4 style={headerStyle}>Resources</h4>
              <ul className="space-y-3">
                {resourceLinks.map((link) => (
                  <li key={link.label}>
                    <a
                      href={link.href}
                      style={linkStyle}
                      className="hover:text-foreground"
                      onMouseEnter={(e) => e.currentTarget.style.color = '#0F1218'}
                      onMouseLeave={(e) => e.currentTarget.style.color = '#4B5263'}
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>

            {/* Column 4 - Legal */}
            <div>
              <h4 style={headerStyle}>Legal</h4>
              <ul className="space-y-3">
                {legalLinks.map((link) => (
                  <li key={link.label}>
                    <a
                      href={link.href}
                      style={linkStyle}
                      className="hover:text-foreground"
                      onMouseEnter={(e) => e.currentTarget.style.color = '#0F1218'}
                      onMouseLeave={(e) => e.currentTarget.style.color = '#4B5263'}
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        {/* ROW 2 - Disclaimer */}
        <div 
          className="mx-auto text-center"
          style={{ 
            maxWidth: '800px', 
            padding: '0 40px 32px 40px',
          }}
        >
          <p
            style={{
              fontSize: '12px',
              color: '#545B6B',
              lineHeight: 1.7,
            }}
          >
            NextBlock is an open-source protocol. The information provided on this website does not constitute investment advice, financial advice, trading advice, or any other sort of advice. You should not treat any of the content as such. Insurance-linked assets involve significant risk. Past performance is not indicative of future results.
          </p>
        </div>

        {/* ROW 3 - Bottom bar */}
        <div
          style={{
            borderTop: '1px solid rgba(0,0,0,0.06)',
          }}
        >
          <div 
            className="mx-auto flex flex-col md:flex-row items-center justify-between gap-4"
            style={{ 
              maxWidth: '1200px', 
              padding: '24px 40px',
            }}
          >
            <p
              style={{
                fontSize: '13px',
                color: '#545B6B',
              }}
            >
              © {COPYRIGHT_YEAR} NextBlock. All rights reserved. · <IconsCredit />
            </p>
            <p
              style={{
                fontSize: '13px',
                color: '#545B6B',
              }}
            >
              Built on Base · Secured by Ethereum
            </p>
          </div>
        </div>
      </motion.footer>
    </div>
  );
};

export default Footer;
