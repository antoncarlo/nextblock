import { AppIcon } from "@/components/shared/AppIcon";

const baseLogo = "/assets/base-logo.webp";
const ethereumLogo = "/assets/ethereum-logo.png";

const techBadges = [
  {
    name: "Base",
    icon: <img src={baseLogo} alt="Base" className="w-5 h-5 object-contain" />,
  },
  {
    name: "Ethereum",
    icon: <img src={ethereumLogo} alt="Ethereum" className="w-5 h-5 object-contain" />,
  },
  {
    name: "Compliant Infrastructure",
    icon: <AppIcon name="compliance" size={20} />,
  },
  {
    name: "Institutional Custody",
    icon: <AppIcon name="custody" size={20} />,
  },
  {
    name: "On-Chain Settlement",
    icon: <AppIcon name="settlement" size={20} />,
  },
];

const KeyBenefitsSection = () => {
  return (
    <section data-track-section="key_benefits" 
      className="py-12 overflow-hidden"
      style={{
        backgroundColor: '#FAFAF8',
        borderTop: '1px solid rgba(0,0,0,0.06)',
        borderBottom: '1px solid rgba(0,0,0,0.06)',
      }}
    >
      <div className="relative">
        <div className="flex animate-scroll">
          {[...techBadges, ...techBadges].map((item, index) => (
            <div
              key={index}
              className="flex-shrink-0 px-12 py-4"
            >
              <span 
                className="flex items-center gap-2 transition-colors whitespace-nowrap"
                style={{ color: '#1B3A6B' }}
              >
                {item.icon}
                <span className="text-base font-medium tracking-wide">
                  {item.name}
                </span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};

export default KeyBenefitsSection;
