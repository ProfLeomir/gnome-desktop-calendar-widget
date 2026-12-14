# GNOME Desktop Calendar Widget

Widget de calendário translúcido escuro (estilo glass) para a área de trabalho do **GNOME Shell 48 (Wayland/X11)**, sincronizado com o **Calendário do GNOME / Google Agenda (Contas Online)**.

## Recursos
- Calendário mensal fixo no papel de parede (lado direito da tela)
- Lista de compromissos do dia com cores distintas por evento
- **Redimensionável:** arraste o ícone `↙` no canto inferior esquerdo para ajustar largura e altura (o tamanho fica salvo em `~/.config/desktop-calendar-widget.json`)
- **Popup de detalhes:** clique em qualquer compromisso para ver a descrição completa (lida do cache do Evolution/Google Agenda), links clicáveis (`🔗 ...`) que abrem no navegador e botão para abrir no Calendário do GNOME
- Pressione **`Esc`** ou clique no **`✕`** para fechar o popup

## Instalação rápida (após formatar)

```bash
git clone https://github.com/ProfLeomir/gnome-desktop-calendar-widget.git
cd gnome-desktop-calendar-widget
chmod +x install.sh
./install.sh
```

Depois, **encerre a sessão (logout) e entre novamente** para o GNOME carregar a extensão.

> **Dica:** para sincronizar com o Google Agenda, conecte sua conta Google em **Configurações → Contas Online** e ative a opção **Calendário**.
