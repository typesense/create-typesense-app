# Run docs/record-demo.sh from the repository root.
Output docs/demo.gif
Require docker
Set Shell "bash"
Set FontSize 17
Set Width 1090
Set Height 1340
Set Padding 20
Set TypingSpeed 45ms
Set WindowBar Colorful
Set BorderRadius 8
Hide
Type "cd $CTA_DEMO_DIR && clear" Enter
Sleep 500ms
Show
Type "npx create-typesense-app@latest --port 8110"
Sleep 600ms
Enter
Wait+Screen@30s /Project name/
Sleep 700ms
Enter
Wait+Screen@30s /Framework\?/
Sleep 1s
# React
Down 5
Sleep 800ms
Enter
Wait+Screen@30s /Typesense server\?/
Sleep 1s
Enter
Wait+Screen@30s /What would you like to search/
Sleep 900ms
Down
Sleep 1s
Enter
Wait+Screen@30s /Path to your JSON/
Type "./products.json"
Sleep 500ms
Enter
Wait+Screen@30s /Collection name/
Sleep 1s
Enter
Wait+Screen@30s /Import into products/
Sleep 2s
Enter
Wait+Screen@180s /localhost:5173/
Sleep 3s
Ctrl+C
Sleep 1s
