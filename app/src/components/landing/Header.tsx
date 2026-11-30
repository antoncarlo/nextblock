"use client";
import { motion, AnimatePresence } from "framer-motion";
import { useState, useEffect } from "react";
const logoBlack = "/assets/logo-black.svg";

// Every entry is a page of its own, not a place on the home page.
const NAV_LINKS: { href: string; label: string }[] = [
  { href: "/market", label: "Market" },
  { href: "/how-it-works", label: "How It Works" },
  { href: "/protocol", label: "Protocol" },
  { href: "/blog", label: "Insights" },
  { href: "/docs", label: "Docs" },
];

const linkStyle: React.CSSProperties = {
  fontFamily: "'Playfair Display', Georgia, serif",
  fontSize: "13px",
  fontWeight: 400,
  letterSpacing: "0.01em",
};

const Header = () => {
  const [isScrolled, setIsScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 50);
    };

    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  return (
    <motion.header
      initial={{ opacity: 0, y: -20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6 }}
      className="fixed top-0 left-0 right-0 z-50 transition-all duration-300 px-4 py-3 md:px-10 md:py-5"
      style={{ backgroundColor: "transparent" }}
    >
      <div
        className="mx-auto flex items-center justify-between md:justify-center relative"
        style={{ maxWidth: "1280px" }}
      >
        {/* Left: Logo — hidden on scroll (desktop); compact on mobile */}
        <motion.a
          href="/"
          aria-label="NextBlock home"
          className="flex items-center md:absolute md:left-0"
          initial={{ opacity: 1 }}
          animate={{
            opacity: isScrolled ? 0 : 1,
            pointerEvents: isScrolled ? "none" : "auto",
          }}
          transition={{ duration: 0.3 }}
        >
          <img src={logoBlack} alt="NextBlock" className="h-20 md:h-[140px] w-auto" />
        </motion.a>

        {/* Center: desktop pill navigation */}
        <div
          className="glass-nav hidden md:flex items-center gap-6 lg:gap-10"
          style={{ padding: "10px 20px" }}
        >
          {NAV_LINKS.map((l) => (
            <a
              key={l.href}
              href={l.href}
              className="text-[#2E3442] transition-colors duration-200 hover:text-[#0F1218]"
              style={linkStyle}
            >
              {l.label}
            </a>
          ))}
          <a href="/app" className="glass-btn glass-btn-secondary glass-btn-sm">
            Launch App
          </a>
          <a href="#waitlist" className="glass-btn glass-btn-primary glass-btn-sm">
            Request Early Access
          </a>
        </div>

        {/* Mobile: hamburger toggle */}
        <button
          type="button"
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
          className="md:hidden glass-pill"
          style={{ width: "44px", height: "44px", padding: 0, justifyContent: "center" }}
        >
          {/* Hamburger / close icon (pure CSS, no icon dep) */}
          <span aria-hidden="true" style={{ position: "relative", width: "18px", height: "12px", display: "block" }}>
            <span style={{ position: "absolute", left: 0, right: 0, top: menuOpen ? "5px" : 0, height: "2px", backgroundColor: "#0F1218", borderRadius: "2px", transform: menuOpen ? "rotate(45deg)" : "none", transition: "all 0.25s" }} />
            <span style={{ position: "absolute", left: 0, right: 0, top: "5px", height: "2px", backgroundColor: "#0F1218", borderRadius: "2px", opacity: menuOpen ? 0 : 1, transition: "opacity 0.2s" }} />
            <span style={{ position: "absolute", left: 0, right: 0, top: menuOpen ? "5px" : "10px", height: "2px", backgroundColor: "#0F1218", borderRadius: "2px", transform: menuOpen ? "rotate(-45deg)" : "none", transition: "all 0.25s" }} />
          </span>
        </button>
      </div>

      {/* Mobile: dropdown panel */}
      <AnimatePresence>
        {menuOpen && (
          <motion.nav
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="glass-panel md:hidden"
            style={{ marginTop: "10px", padding: "10px", display: "flex", flexDirection: "column", gap: "4px" }}
          >
            {NAV_LINKS.map((l) => (
              <a
                key={l.href}
                href={l.href}
                onClick={() => setMenuOpen(false)}
                style={{ ...linkStyle, fontSize: "15px", padding: "12px 14px", borderRadius: "10px", color: "#2E3442" }}
              >
                {l.label}
              </a>
            ))}
            <a
              href="/app"
              onClick={() => setMenuOpen(false)}
              className="glass-btn glass-btn-secondary mt-1"
            >
              Launch App
            </a>
            <a
              href="#waitlist"
              onClick={() => setMenuOpen(false)}
              className="glass-btn glass-btn-primary mt-1"
            >
              Request Early Access
            </a>
          </motion.nav>
        )}
      </AnimatePresence>
    </motion.header>
  );
};

export default Header;
