import "./styles/tokens.css";
import "./globals.css";
import "./styles/home.css";
import "./styles/diagnostic.css";
import "./styles/explore.css";
import "./styles/results.css";
import "./styles/route.css";
export const metadata={title:"Вектор — навигатор возможностей",description:"Региональный навигатор образовательных и профессиональных возможностей"};
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="ru"><body>{children}</body></html>}
