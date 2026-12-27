require('dotenv').config();
require('ffmpeg-static');
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, PermissionsBitField, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { joinVoiceChannel, getVoiceConnection, createAudioPlayer, createAudioResource, NoSubscriberBehavior } = require('@discordjs/voice');
const googleTTS = require('google-tts-api');
const mongoose = require('mongoose');

// --- CONEXIÓN A LA BASE DE DATOS (NUBE) ---
mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log('¡Conectado a la base de datos de MongoDB con éxito!'))
    .catch(err => console.error('Error conectando a MongoDB:', err));

// --- ESQUEMAS DE MEMORIA INMORTAL ---
const UserDataSchema = new mongoose.Schema({
    userId: String,
    names: [{ name: String, date: Number }],
    avatars: [{ url: String, date: Number }],
    afk: { reason: String, timestamp: Number, isAfk: { type: Boolean, default: false } }
});
const UserData = mongoose.model('UserData', UserDataSchema);

const ServerDataSchema = new mongoose.Schema({
    guildId: String,
    welcomeChannel: String,
    ticketCategory: String,
    prefix: { type: String, default: '$' } 
});
const ServerData = mongoose.model('ServerData', ServerDataSchema);

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildPresences 
    ]
});

const player = createAudioPlayer({
    behaviors: { noSubscriber: NoSubscriberBehavior.Pause }
});

// Memorias temporales
const giveaways = new Map();
const snipes = new Map();

function formatTimeAFK(ms) {
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return `${seconds} seconds`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} minute${minutes !== 1 ? 's' : ''}`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hour${hours !== 1 ? 's' : ''}`;
    const days = Math.floor(hours / 24);
    return `${days} day${days !== 1 ? 's' : ''}`;
}

// --- EVENTO ESPÍA DE MENSAJES BORRADOS (SNIPE) ---
client.on('messageDelete', message => {
    if (message.partial || (message.author && message.author.bot)) return;
    
    snipes.set(message.channel.id, {
        content: message.content,
        author: message.author,
        image: message.attachments.first() ? message.attachments.first().proxyURL : null,
        timestamp: Date.now()
    });
});

// --- EVENTO ESPÍA: GUARDAR NOMBRES Y AVATARES EN LA NUBE ---
client.on('userUpdate', async (oldUser, newUser) => {
    if (oldUser.username !== newUser.username) {
        await UserData.findOneAndUpdate(
            { userId: newUser.id },
            { $push: { names: { name: oldUser.username, date: Date.now() } } },
            { upsert: true, new: true }
        );
    }
    if (oldUser.displayAvatarURL() !== newUser.displayAvatarURL()) {
        await UserData.findOneAndUpdate(
            { userId: newUser.id },
            { $push: { avatars: { url: oldUser.displayAvatarURL({ size: 1024, extension: 'png', forceStatic: false }), date: Date.now() } } },
            { upsert: true, new: true }
        );
    }
});

// --- EVENTO DE BIENVENIDAS DESDE LA NUBE ---
client.on('guildMemberAdd', async member => {
    const serverData = await ServerData.findOne({ guildId: member.guild.id });
    if (!serverData || !serverData.welcomeChannel) return;

    const canalBienvenida = member.guild.channels.cache.get(serverData.welcomeChannel);
    if (!canalBienvenida) return; 

    const embedBienvenida = new EmbedBuilder()
        .setColor('#5865F2') 
        .setDescription(`**Ha ingresado un nuevo pendejo**\n\n**/skokka**\nvc ㅤㅤㅤㅤActivos **<#1550339180465225809> <#1550326588988719135> **\nDisfruta el server\n\n<@${member.id}> <:13858858839446651201:1550357915641053235>`)
        .setImage('https://cdn.discordapp.com/attachments/1550326588988719138/1550357314031321200/file_00000000611c820eaeff89f84ce2add0.png?ex=6aae0a43&is=6aacb8c3&hm=229785e046ba2d63c1a4a8282aaadddffa490d442f1dd5101bd6b0915d29f3d5&'); 

    canalBienvenida.send({ embeds: [embedBienvenida] }).catch(console.error);
});

// --- COMANDOS SLASH ---
const commands = [
    new SlashCommandBuilder().setName('join').setDescription('Me uno a tu vc y no me salgo.'),
    new SlashCommandBuilder().setName('leave').setDescription('Me desconecto del vc.'),
    new SlashCommandBuilder()
        .setName('tts')
        .setDescription('Leo un mensaje en voz alta en el canal de voz.')
        .addStringOption(option => option.setName('mensaje').setDescription('Lo que quieres que diga').setRequired(true)),
    new SlashCommandBuilder().setName('stage_up').setDescription('Me conecto al Stage.'),
    new SlashCommandBuilder().setName('stage_down').setDescription('Me bajo a la audiencia.'),
    new SlashCommandBuilder()
        .setName('mute_all')
        .setDescription('Mutea a todos en el vc (Requiere permisos).')
        .setDefaultMemberPermissions(PermissionsBitField.Flags.MuteMembers),
    new SlashCommandBuilder()
        .setName('unmute_all')
        .setDescription('Quita muteo a todos en el vc (Requiere permisos).')
        .setDefaultMemberPermissions(PermissionsBitField.Flags.MuteMembers),
    new SlashCommandBuilder()
        .setName('sorteo')
        .setDescription('Abre el panel para crear un nuevo sorteo (Giveaway).')
        .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageEvents),
    new SlashCommandBuilder()
        .setName('reroll')
        .setDescription('Elige un nuevo ganador para un sorteo finalizado.')
        .addStringOption(option => option.setName('id').setDescription('El ID del sorteo').setRequired(true))
        .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageEvents),
    new SlashCommandBuilder()
        .setName('wlc')
        .setDescription('Configura el canal de bienvenidas para este servidor.')
        .addChannelOption(option => option.setName('canal').setDescription('El canal de bienvenidas.').setRequired(true))
        .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageGuild)
];

client.once('ready', async () => {
    console.log(`¡Conectado como ${client.user.tag}!`);

    // --- REINICIO MASIVO DE PREFIJOS A '$' EN TODOS LOS SERVIDORES ---
    try {
        const resultado = await ServerData.updateMany({}, { $set: { prefix: '$' } });
        console.log(`¡Prefijos restablecidos a '$' en ${resultado.modifiedCount} servidores!`);
    } catch (e) {
        console.error("Error al resetear prefijos:", e);
    }

    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    try {
        await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
        console.log('Comandos Slash listos.');
    } catch (error) {
        console.error(error);
    }
});

client.on('interactionCreate', async interaction => {
    
    // --- LÓGICA DE TICKETS ---
    if (interaction.isButton() && interaction.customId === 'create_ticket') {
        const serverData = await ServerData.findOne({ guildId: interaction.guild.id });
        
        if (!serverData || !serverData.ticketCategory) {
            return interaction.reply({ content: '<a:eao:1530361045066055790> El sistema de tickets no está configurado correctamente.', ephemeral: true });
        }

        const category = interaction.guild.channels.cache.get(serverData.ticketCategory);
        if (!category) {
            return interaction.reply({ content: '<a:eao:1530361045066055790> La categoría asignada para los tickets ya no existe.', ephemeral: true });
        }

        try {
            const ticketChannel = await interaction.guild.channels.create({
                name: `ticket-${interaction.user.username}`,
                type: ChannelType.GuildText,
                parent: category.id,
                permissionOverwrites: [
                    {
                        id: interaction.guild.id, 
                        deny: [PermissionsBitField.Flags.ViewChannel],
                    },
                    {
                        id: interaction.user.id, 
                        allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.AttachFiles],
                    },
                    {
                        id: client.user.id, 
                        allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ManageChannels],
                    }
                ]
            });

            await interaction.reply({ content: `🎟️ Ticket creado exitosamente: ${ticketChannel}`, ephemeral: true });

            const embedInside = new EmbedBuilder()
                .setTitle('Sistema de Soporte | /skokka')
                .setDescription(`¡Hola ${interaction.user}! Un miembro del staff te atenderá pronto.\nDescribe tu problema aquí abajo.\n\nPara cerrar este ticket, pulsa el botón rojo.`)
                .setColor('#2b2d31');
            
            const closeRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('close_ticket')
                    .setLabel('Cerrar Ticket')
                    .setEmoji('🔒')
                    .setStyle(ButtonStyle.Danger)
            );

            await ticketChannel.send({ content: `<@${interaction.user.id}>`, embeds: [embedInside], components: [closeRow] });
        } catch (error) {
            interaction.reply({ content: '<a:eao:1530361045066055790> Hubo un error al crear tu ticket. Probablemente me falten permisos.', ephemeral: true });
        }
    }

    if (interaction.isButton() && interaction.customId === 'close_ticket') {
        await interaction.reply('🔒 Cerrando este ticket en 5 segundos...');
        setTimeout(() => {
            interaction.channel.delete().catch(()=>{});
        }, 5000);
    }

    // --- LÓGICA DE SORTEOS ---
    if (interaction.isModalSubmit() && interaction.customId === 'sorteo_modal') {
        const duracionStr = interaction.fields.getTextInputValue('duracion').toLowerCase();
        const ganadoresCount = parseInt(interaction.fields.getTextInputValue('ganadores')) || 1;
        const premio = interaction.fields.getTextInputValue('premio');
        const descripcion = interaction.fields.getTextInputValue('descripcion');

        let ms = 60000; 
        if (duracionStr.includes('m')) ms = parseInt(duracionStr) * 60000;
        else if (duracionStr.includes('h')) ms = parseInt(duracionStr) * 3600000;
        else if (duracionStr.includes('d')) ms = parseInt(duracionStr) * 86400000;
        else ms = parseInt(duracionStr) * 60000; 

        const endTime = Date.now() + ms;

        const embed = new EmbedBuilder()
            .setTitle(`🎉 Sorteo: ${premio}`)
            .setDescription(`${descripcion ? descripcion + '\n\n' : ''}<a:TP_whitearrow:1495072756876972032> **Termina:** <t:${Math.floor(endTime / 1000)}:R>\n<a:TP_whitearrow:1495072756876972032> **Host:** ${interaction.user}\n<a:TP_whitearrow:1495072756876972032> **Ganadores:** ${ganadoresCount}\n<a:TP_whitearrow:1495072756876972032> **Participantes:** 0`)
            .setColor('#5865F2');

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('participar_sorteo').setLabel('Participar').setStyle(ButtonStyle.Success).setEmoji('🎉'),
            new ButtonBuilder().setCustomId('ver_participantes').setLabel('Ver Participantes').setStyle(ButtonStyle.Secondary).setEmoji('👥')
        );

        await interaction.reply({ content: '<a:Tic:1495072769820332226> Sorteo creado con éxito.', ephemeral: true });
        const gwMessage = await interaction.channel.send({ embeds: [embed], components: [row] });

        giveaways.set(gwMessage.id, { message: gwMessage, participants: new Set(), winnersCount: ganadoresCount, prize: premio, description: descripcion, host: interaction.user, endTime: endTime, ended: false });

        setTimeout(async () => {
            const gw = giveaways.get(gwMessage.id);
            if (!gw || gw.ended) return;
            gw.ended = true;

            const participantsArray = Array.from(gw.participants);
            let winners = [];
            if (participantsArray.length > 0) {
                const shuffled = participantsArray.sort(() => 0.5 - Math.random());
                winners = shuffled.slice(0, gw.winnersCount);
            }

            const endedEmbed = new EmbedBuilder()
                .setTitle(`🎉 Sorteo Finalizado: ${premio}`)
                .setDescription(`${descripcion ? descripcion + '\n\n' : ''}<a:TP_whitearrow:1495072756876972032> **Terminó:** <t:${Math.floor(Date.now() / 1000)}:R>\n<a:TP_whitearrow:1495072756876972032> **Host:** ${gw.host}\n<a:TP_whitearrow:1495072756876972032> **Entradas:** ${gw.participants.size}\n<a:TP_whitearrow:1495072756876972032> **Ganadores:** ${winners.length > 0 ? winners.map(w => `<@${w}>`).join(', ') : 'Nadie participó :('}`)
                .setColor('#2b2d31')
                .setFooter({ text: `ID del Sorteo: ${gwMessage.id}` });

            const disabledRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('participar_sorteo').setLabel('Finalizado').setStyle(ButtonStyle.Secondary).setDisabled(true),
                new ButtonBuilder().setCustomId('ver_participantes').setLabel('Ver Participantes').setStyle(ButtonStyle.Secondary)
            );

            await gwMessage.edit({ embeds: [endedEmbed], components: [disabledRow] }).catch(()=>{});

            if (winners.length > 0) await gwMessage.reply(`🎉 ¡Felicidades ${winners.map(w => `<@${w}>`).join(', ')}! Ganaste(n) **${premio}**.\n*(Usa \`/reroll id:${gwMessage.id}\` si necesitas cambiar al ganador)*`);
            else await gwMessage.reply(`😔 Nadie participó en el sorteo de **${premio}**.`);
        }, ms);
        return;
    }

    if (interaction.isButton() && ['participar_sorteo', 'ver_participantes'].includes(interaction.customId)) {
        const gw = giveaways.get(interaction.message.id);
        if (!gw) return interaction.reply({ content: '<a:eao:1530361045066055790> Este sorteo ya caducó o no existe.', ephemeral: true });
        
        if (interaction.customId === 'participar_sorteo') {
            if (gw.ended) return interaction.reply({ content: '<a:eao:1530361045066055790> El sorteo ya terminó.', ephemeral: true });
            if (gw.participants.has(interaction.user.id)) {
                gw.participants.delete(interaction.user.id);
                updateGiveawayEmbed(gw);
                return interaction.reply({ content: '🚪 Saliste del sorteo.', ephemeral: true });
            } else {
                gw.participants.add(interaction.user.id);
                updateGiveawayEmbed(gw);
                return interaction.reply({ content: '🎉 ¡Estás participando en el sorteo!', ephemeral: true });
            }
        }

        if (interaction.customId === 'ver_participantes') {
            const list = Array.from(gw.participants).map(id => `<@${id}>`).join(', ');
            return interaction.reply({ content: `**Participantes (${gw.participants.size}):**\n${list || 'Nadie se ha unido aún.'}`, ephemeral: true, allowedMentions: { users: [] } });
        }
    }

    if (!interaction.isChatInputCommand()) return;
    const { commandName } = interaction;
    const memberVoiceChannel = interaction.member?.voice?.channel;

    if (commandName === 'wlc') {
        const canal = interaction.options.getChannel('canal');
        await ServerData.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { welcomeChannel: canal.id },
            { upsert: true }
        );
        await interaction.reply({ content: `<a:Tic:1495072769820332226> Listo we, las bienvenidas ahora caerán en ${canal}.`, ephemeral: true });
    }
    else if (commandName === 'sorteo') {
        const modal = new ModalBuilder().setCustomId('sorteo_modal').setTitle('Crear un Sorteo');
        const duracionInput = new TextInputBuilder().setCustomId('duracion').setLabel('Duración (Ej: 10m, 2h, 1d)').setStyle(TextInputStyle.Short).setPlaceholder('10m').setRequired(true);
        const ganadoresInput = new TextInputBuilder().setCustomId('ganadores').setLabel('Número de Ganadores').setStyle(TextInputStyle.Short).setValue('1').setRequired(true);
        const premioInput = new TextInputBuilder().setCustomId('premio').setLabel('Premio').setStyle(TextInputStyle.Short).setRequired(true);
        const descInput = new TextInputBuilder().setCustomId('descripcion').setLabel('Descripción (Reglas, Requisitos...)').setStyle(TextInputStyle.Paragraph).setRequired(false);
        modal.addComponents(new ActionRowBuilder().addComponents(duracionInput), new ActionRowBuilder().addComponents(ganadoresInput), new ActionRowBuilder().addComponents(premioInput), new ActionRowBuilder().addComponents(descInput));
        await interaction.showModal(modal);
    }
    else if (commandName === 'reroll') {
        const gwId = interaction.options.getString('id');
        const gw = giveaways.get(gwId);
        if (!gw) return interaction.reply({ content: '<a:eao:1530361045066055790> No encontré un sorteo.', ephemeral: true });
        if (!gw.ended) return interaction.reply({ content: '<a:eao:1530361045066055790> Aún no termina.', ephemeral: true });
        if (gw.participants.size === 0) return interaction.reply({ content: '<a:eao:1530361045066055790> Nadie participó.', ephemeral: true });
        const participantsArray = Array.from(gw.participants);
        const newWinnerId = participantsArray[Math.floor(Math.random() * participantsArray.length)];
        await interaction.reply(`🎉 **¡REROLL!** 🎉\n¡Felicidades <@${newWinnerId}>! Ganaste el reroll de **${gw.prize}**.`);
    }
    else if (commandName === 'join') {
        if (!memberVoiceChannel) return interaction.reply({ content: '<a:eao:1530361045066055790> Métete a un vc primero pendejo :v', ephemeral: true });
        const connection = joinVoiceChannel({ channelId: memberVoiceChannel.id, guildId: interaction.guild.id, adapterCreator: interaction.guild.voiceAdapterCreator });
        connection.subscribe(player);
        await interaction.reply(`<a:Osi:1495102958432419910> Me meti a **${memberVoiceChannel.name}**, ahora no chingues we`);
    }
    else if (commandName === 'leave') {
        const connection = getVoiceConnection(interaction.guild.id);
        if (!connection) return interaction.reply({ content: '<a:eao:1530361045066055790> No estoy en un vc.', ephemeral: true });
        connection.destroy();
        await interaction.reply('<:2cochon:1525032398952202321> Me voy we alv');
    }
    else if (commandName === 'tts') {
        const connection = getVoiceConnection(interaction.guild.id);
        if (!connection) return interaction.reply({ content: '<a:eao:1530361045066055790> Usa /join primero', ephemeral: true });
        const texto = interaction.options.getString('mensaje');
        await interaction.reply(`<a:Tic:1495072769820332226> Listo we, dije: "${texto}"`);
        const url = googleTTS.getAudioUrl(texto, { lang: 'es', slow: false, host: 'https://translate.google.com' });
        const resource = createAudioResource(url);
        player.play(resource);
    }
    else if (commandName === 'stage_up') {
        const botMember = interaction.guild.members.me;
        if (!botMember.voice.channel || botMember.voice.channel.type !== ChannelType.GuildStageVoice) return interaction.reply({ content: '<a:eao:1530361045066055790> No estamos en un Stage.', ephemeral: true });
        await botMember.voice.setSuppressed(false);
        await interaction.reply('<:2chasseurgold:1525032390177587290> Micro agarrado.');
    }
    else if (commandName === 'stage_down') {
        const botMember = interaction.guild.members.me;
        if (!botMember.voice.channel || botMember.voice.channel.type !== ChannelType.GuildStageVoice) return interaction.reply({ content: '<a:eao:1530361045066055790> No estamos en un Stage.', ephemeral: true });
        await botMember.voice.setSuppressed(true);
        await interaction.reply('<a:SA_CH_IconLoading:1536550965761802290> Bajando a la audiencia.');
    }
    else if (commandName === 'mute_all') {
        if (!memberVoiceChannel) return interaction.reply({ content: '<a:eao:1530361045066055790> Entra a un VC primero.', ephemeral: true });
        await interaction.deferReply();
        memberVoiceChannel.members.forEach(async (m) => { if (!m.user.bot) await m.voice.setMute(true).catch(()=>{}); });
        await interaction.editReply('<:3quete:1525032387136716960> Todos silenciados en el VC.');
    }
    else if (commandName === 'unmute_all') {
        if (!memberVoiceChannel) return interaction.reply({ content: '<a:eao:1530361045066055790> Entra a un VC primero.', ephemeral: true });
        await interaction.deferReply();
        memberVoiceChannel.members.forEach(async (m) => { if (!m.user.bot) await m.voice.setMute(false).catch(()=>{}); });
        await interaction.editReply('<:3orb:1525032401854795827> Todos desilenciados en el VC.');
    }
});

function updateGiveawayEmbed(gw) {
    const embed = new EmbedBuilder()
        .setTitle(`🎉 Sorteo: ${gw.prize}`)
        .setDescription(`${gw.description ? gw.description + '\n\n' : ''}<a:TP_whitearrow:1495072756876972032> **Termina:** <t:${Math.floor(gw.endTime / 1000)}:R>\n<a:TP_whitearrow:1495072756876972032> **Host:** ${gw.host}\n<a:TP_whitearrow:1495072756876972032> **Ganadores:** ${gw.winnersCount}\n<a:TP_whitearrow:1495072756876972032> **Participantes:** ${gw.participants.size}`)
        .setColor('#5865F2');
    gw.message.edit({ embeds: [embed] }).catch(()=>{});
}

client.on('messageCreate', async message => {
    if (message.author.bot || !message.guild) return;
    let serverData = await ServerData.findOne({ guildId: message.guild.id });
    const PREFIX = (serverData && serverData.prefix) ? serverData.prefix : '$';

    let authorData = await UserData.findOne({ userId: message.author.id });
    if (authorData && authorData.afk && authorData.afk.isAfk) {
        const timePassed = Date.now() - authorData.afk.timestamp;
        authorData.afk.isAfk = false;
        await authorData.save();
        message.reply({ embeds: [new EmbedBuilder().setColor('#2b2d31').setDescription(`👋 ${message.author}: Welcome back! You were AFK for **${formatTimeAFK(timePassed)}**`)] }).then(m => setTimeout(() => m.delete().catch(()=>{}), 15000));
    }

    if (message.mentions.users.size > 0) {
        for (const user of message.mentions.users.values()) {
            const mentionedData = await UserData.findOne({ userId: user.id });
            if (mentionedData && mentionedData.afk && mentionedData.afk.isAfk) {
                message.reply({ embeds: [new EmbedBuilder().setColor('#2b2d31').setDescription(`💤 **${user.username}** is currently AFK: **${mentionedData.afk.reason}**`)] }).then(m => setTimeout(() => m.delete().catch(()=>{}), 15000));
            }
        }
    }

    if (!message.content.startsWith(PREFIX)) return;
    const args = message.content.slice(PREFIX.length).trim().split(/ +/);
    const command = args.shift().toLowerCase();

    if (command === 'prefix') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) return message.reply('No tienes permiso para cambiar el prefijo.');
        const newPrefix = args[0];
        if (!newPrefix) return message.reply(`El prefijo actual es: **${PREFIX}**\nPara cambiarlo usa: \`${PREFIX}prefix <nuevo_prefijo>\``);
        if (newPrefix.length > 3) return message.reply('El prefijo no puede tener más de 3 letras o símbolos, wey.');
        await ServerData.findOneAndUpdate({ guildId: message.guild.id }, { prefix: newPrefix }, { upsert: true });
        message.reply({ embeds: [new EmbedBuilder().setColor('#2b2d31').setDescription(`✅ El prefijo ha sido cambiado a **${newPrefix}**\nAhora los comandos se usan así: \`${newPrefix}comandos\``)] });
        return;
    }
    if (command === 'lock' || command === 'l') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) return message.reply('No tienes permiso para bloquear canales.');
        try {
            await message.channel.permissionOverwrites.edit(message.guild.id, { [PermissionsBitField.Flags.SendMessages]: false });
            message.reply({ embeds: [new EmbedBuilder().setColor('#ff3333').setDescription('🔒 Este canal ha sido bloqueado alv. Nadie puede escribir.')] });
        } catch (error) { message.reply('Error: Revisa mis permisos o asegúrate de que pueda editar este canal.'); }
    }

    if (command === 'unlock' || command === 'u') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) return message.reply('No tienes permiso para desbloquear canales.');
        try {
            await message.channel.permissionOverwrites.edit(message.guild.id, { [PermissionsBitField.Flags.SendMessages]: null });
            message.reply({ embeds: [new EmbedBuilder().setColor('#33ff55').setDescription('🔓 Este canal ha sido desbloqueado. Ya pueden hablar.')] });
        } catch (error) { message.reply('Error: Revisa mis permisos o asegúrate de que pueda editar este canal.'); }
    }

    if (command === 'tickets') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) return message.reply('No tienes permiso para configurar tickets.');
        const categoryId = args[0];
        if (!categoryId) return message.reply(`Uso correcto: \`${PREFIX}tickets <ID_CATEGORIA>\``);
        const category = message.guild.channels.cache.get(categoryId);
        if (!category || category.type !== ChannelType.GuildCategory) return message.reply('Esa ID no es válida. Asegúrate de copiar la ID de una **Categoría**.');
        await ServerData.findOneAndUpdate({ guildId: message.guild.id }, { ticketCategory: categoryId }, { upsert: true });
        const embed = new EmbedBuilder().setTitle('Solicitar y Crear Roles | /skokka').setDescription('hola, presiona el botón de abajo para abrir ticket y solicitar tu rol deseado.').setColor('#2b2d31').setFooter({ text: '@discord.gg/skokka', iconURL: client.user.displayAvatarURL() });
        const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('create_ticket').setLabel('crear ticket').setEmoji('<:jen:1529951834591068302>').setStyle(ButtonStyle.Secondary));
        await message.channel.send({ embeds: [embed], components: [row] });
        message.delete().catch(()=>{});
    }

    if (command === 'snipe' || command === 's') {
        const sniped = snipes.get(message.channel.id);
        if (!sniped) return message.reply('No hay nada recién borrado aquí, we.');
        const embed = new EmbedBuilder().setAuthor({ name: sniped.author.tag, iconURL: sniped.author.displayAvatarURL() }).setDescription(sniped.content || '*(Mensaje sin texto)*').setColor('#2b2d31').setFooter({ text: 'Borrado hace' }).setTimestamp(sniped.timestamp);
        if (sniped.image) embed.setImage(sniped.image);
        message.reply({ embeds: [embed] });
    }

    if (command === 'clearsnipes' || command === 'cs') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageMessages)) return message.reply('No tienes permiso para borrar la evidencia.');
        snipes.delete(message.channel.id);
        message.reply({ embeds: [new EmbedBuilder().setColor('#2b2d31').setDescription('🧹 Los snipes de este canal han sido limpiados alv.')] });
    }

    if (command === 'afk') {
        const reason = args.join(' ') || 'AFK';
        await UserData.findOneAndUpdate({ userId: message.author.id }, { afk: { reason, timestamp: Date.now(), isAfk: true } }, { upsert: true });
        message.reply({ embeds: [new EmbedBuilder().setColor('#43b581').setDescription(`✅ ${message.author}: You are now AFK with status: **${reason}**`)] });
        return;
    }

    if (command === 'names') {
        const targetUser = message.mentions.users.first() || (args[0] ? client.users.cache.get(args[0]) : message.author);
        if (!targetUser) return message.reply('No encontré a ese usuario.');
        const dbUser = await UserData.findOne({ userId: targetUser.id });
        const history = dbUser ? dbUser.names : [];
        if (history.length === 0) return message.reply('Este usuario no tiene ningún historial guardado, we.');
        const displayHistory = [...history].reverse();
        displayHistory.unshift({ name: targetUser.username, date: Date.now() });
        const formattedHistory = displayHistory.map((h, i) => `**${i + 1}.** ${h.name} - ${i === 0 ? '*(Actual)*' : `<t:${Math.floor(h.date / 1000)}:R>`}`);
        const pages = [];
        for (let i = 0; i < formattedHistory.length; i += 10) pages.push(formattedHistory.slice(i, i + 10));
        let currentPage = 0;
        const embed = new EmbedBuilder().setTitle(`Historial de nombres de ${targetUser.username}`).setColor('#2b2d31').setDescription(`${pages[currentPage].join('\n')}`).setFooter({ text: `Page ${currentPage + 1}/${pages.length}` });
        if (pages.length > 1) {
            const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('prev').setLabel('◀').setStyle(ButtonStyle.Secondary), new ButtonBuilder().setCustomId('next').setLabel('▶').setStyle(ButtonStyle.Secondary));
            const msg = await message.reply({ embeds: [embed], components: [row] });
            const collector = msg.createMessageComponentCollector({ time: 60000 });
            collector.on('collect', async i => {
                if (i.user.id !== message.author.id) return i.reply({ content: 'Usa tu propio comando.', ephemeral: true });
                if (i.customId === 'prev') currentPage = currentPage > 0 ? currentPage - 1 : pages.length - 1;
                if (i.customId === 'next') currentPage = currentPage + 1 < pages.length ? currentPage + 1 : 0;
                embed.setDescription(`${pages[currentPage].join('\n')}`).setFooter({ text: `Page ${currentPage + 1}/${pages.length}` });
                await i.update({ embeds: [embed], components: [row] });
            });
            collector.on('end', () => msg.edit({ components: [] }).catch(()=>{}));
        } else { await message.reply({ embeds: [embed] }); }
    }

    if (command === 'clearnames') {
        await UserData.findOneAndUpdate({ userId: message.author.id }, { $set: { names: [] } });
        message.reply({ embeds: [new EmbedBuilder().setColor('#2b2d31').setDescription(`🗑️ **${message.author.username}**, tu historial de nombres ha sido borrado.`)] });
    }

    if (command === 'avatars' || command === 'avs') {
        const targetUser = message.mentions.users.first() || (args[0] ? client.users.cache.get(args[0]) : message.author);
        if (!targetUser) return message.reply('No encontré a ese usuario.');
        const dbUser = await UserData.findOne({ userId: targetUser.id });
        const history = dbUser ? dbUser.avatars : [];
        if (history.length === 0) return message.reply('Este usuario no tiene ningún historial de avatares guardado.');
        const reversedHistory = [...history].reverse();
        reversedHistory.unshift({ url: targetUser.displayAvatarURL({ size: 1024, extension: 'png', forceStatic: false }), date: Date.now(), actual: true });
        let currentPage = 0;
        const embed = new EmbedBuilder().setTitle(`Historial de avatares de ${targetUser.username}`).setColor('#2b2d31').setDescription(`Avatar **${currentPage + 1}** de **${reversedHistory.length}**\n*(${reversedHistory[currentPage].actual ? 'Avatar actual' : `Cambiado <t:${Math.floor(reversedHistory[currentPage].date / 1000)}:R>`})*`).setImage(reversedHistory[currentPage].url);
        if (reversedHistory.length > 1) {
            const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('prev').setLabel('◀').setStyle(ButtonStyle.Secondary), new ButtonBuilder().setCustomId('next').setLabel('▶').setStyle(ButtonStyle.Secondary));
            const msg = await message.reply({ embeds: [embed], components: [row] });
            const collector = msg.createMessageComponentCollector({ time: 60000 });
            collector.on('collect', async i => {
                if (i.user.id !== message.author.id) return i.reply({ content: 'Usa tu propio comando.', ephemeral: true });
                if (i.customId === 'prev') currentPage = currentPage > 0 ? currentPage - 1 : reversedHistory.length - 1;
                if (i.customId === 'next') currentPage = currentPage + 1 < reversedHistory.length ? currentPage + 1 : 0;
                embed.setDescription(`Avatar **${currentPage + 1}** de **${reversedHistory.length}**\n*(${reversedHistory[currentPage].actual ? 'Avatar actual' : `Cambiado <t:${Math.floor(reversedHistory[currentPage].date / 1000)}:R>`})*`).setImage(reversedHistory[currentPage].url);
                await i.update({ embeds: [embed], components: [row] });
            });
            collector.on('end', () => msg.edit({ components: [] }).catch(()=>{}));
        } else { await message.reply({ embeds: [embed] }); }
    }

    if (command === 'clearavatars') {
        await UserData.findOneAndUpdate({ userId: message.author.id }, { $set: { avatars: [] } });
        message.reply({ embeds: [new EmbedBuilder().setColor('#2b2d31').setDescription(`🗑️ **${message.author.username}**, tu historial de avatares ha sido borrado.`)] });
    }
    if (command === 'autopurge') {
        await message.delete().catch(()=>{});
        try {
            const fetched = await message.channel.messages.fetch({ limit: 100 });
            const userMessages = fetched.filter(m => m.author.id === message.author.id);
            if (userMessages.size === 0) return message.channel.send('No encontré mensajes recientes tuyos aquí.').then(m => setTimeout(() => m.delete(), 3000));
            await message.channel.bulkDelete(userMessages, true);
            message.channel.send(`🧹 Limpié **${userMessages.size}** de tus mensajes en este canal.`).then(m => setTimeout(() => m.delete(), 4000));
        } catch (error) { message.channel.send('Error intentando borrar tus mensajes.'); }
    }

    if (command === 'roles') {
        const roles = message.guild.roles.cache.filter(r => r.id !== message.guild.id).sort((a, b) => b.position - a.position).map(r => `${r} (${r.id})`);
        if (roles.length === 0) return message.reply('No hay roles creados.');
        const pages = [];
        for (let i = 0; i < roles.length; i += 10) pages.push(roles.slice(i, i + 10));
        let currentPage = 0;
        const embed = new EmbedBuilder().setTitle('Roles').setColor(message.guild.members.me.displayHexColor || '#2b2d31').setDescription(`${pages[currentPage].join('\n')}`).setFooter({ text: `Page ${currentPage + 1}/${pages.length}`, iconURL: client.user.displayAvatarURL() });
        if (pages.length > 1) {
            const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('prev').setLabel('◀').setStyle(ButtonStyle.Primary), new ButtonBuilder().setCustomId('next').setLabel('▶').setStyle(ButtonStyle.Primary));
            const msg = await message.reply({ embeds: [embed], components: [row] });
            const collector = msg.createMessageComponentCollector({ time: 60000 });
            collector.on('collect', async i => {
                if (i.user.id !== message.author.id) return i.reply({ content: 'Usa tu comando.', ephemeral: true });
                if (i.customId === 'prev') currentPage = currentPage > 0 ? currentPage - 1 : pages.length - 1;
                if (i.customId === 'next') currentPage = currentPage + 1 < pages.length ? currentPage + 1 : 0;
                embed.setDescription(`${pages[currentPage].join('\n')}`).setFooter({ text: `Page ${currentPage + 1}/${pages.length}`, iconURL: client.user.displayAvatarURL() });
                await i.update({ embeds: [embed], components: [row] });
            });
            collector.on('end', () => msg.edit({ components: [] }).catch(()=>{}));
        } else { await message.reply({ embeds: [embed] }); }
    }

    if (command === 'role' || command === 'r') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageRoles)) return message.reply('No tienes permiso.');
        if (args.length < 2) return message.reply(`Uso correcto: \`${PREFIX}role @usuario NombreDelRol\``);
        const targetUser = message.mentions.members.first() || message.guild.members.cache.get(args[0]) || message.guild.members.cache.find(m => m.user.username.toLowerCase() === args[0].toLowerCase());
        if (!targetUser) return message.reply('No encontré a ese usuario.');
        const roleQuery = args.slice(1).join(' ').toLowerCase();
        const targetRole = message.mentions.roles.first() || message.guild.roles.cache.get(roleQuery) || message.guild.roles.cache.find(r => r.name.toLowerCase() === roleQuery);
        if (!targetRole) return message.reply('No encontré ese rol.');
        try {
            if (targetUser.roles.cache.has(targetRole.id)) {
                await targetUser.roles.remove(targetRole);
                message.reply({ embeds: [new EmbedBuilder().setColor('#ff3333').setDescription(`Le quité el rol ${targetRole} a ${targetUser}.`)] });
            } else {
                await targetUser.roles.add(targetRole);
                message.reply({ embeds: [new EmbedBuilder().setColor('#33ff55').setDescription(`Le di el rol ${targetRole} a ${targetUser}.`)] });
            }
        } catch (error) { message.reply('Error: Mi rol debe estar MÁS ARRIBA que el rol que intentas dar.'); }
    }

    if (command === 'fn') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageNicknames)) return message.reply('No tienes permiso.');
        let targetMember = null;
        let nickArgs = [];
        if (message.reference && message.reference.messageId) {
            const repliedMsg = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
            if (repliedMsg) targetMember = repliedMsg.member;
            nickArgs = args;
        } else {
            targetMember = message.mentions.members.first();
            if (targetMember) nickArgs = args.filter(a => !a.includes(targetMember.id));
            else {
                const possibleIdIndex = args.findIndex(a => /^\d{17,19}$/.test(a));
                if (possibleIdIndex !== -1) {
                    targetMember = await message.guild.members.fetch(args[possibleIdIndex]).catch(() => null);
                    if (targetMember) nickArgs = args.filter((_, index) => index !== possibleIdIndex);
                }
            }
        }
        if (!targetMember) return message.reply('No encontré al usuario.');
        const newNickname = nickArgs.join(' ');
        if (!newNickname) return message.reply(`Uso correcto: \`${PREFIX}fn @usuario Nuevo Apodo\``);
        try {
            await targetMember.setNickname(newNickname);
            message.reply({ embeds: [new EmbedBuilder().setColor('#33ff55').setDescription(`Apodo forzado a **${newNickname}** para ${targetMember}.`)] });
        } catch (error) { message.reply('Error: Esa persona tiene un rol igual o más alto que yo.'); }
    }

    if (command === 'clear' || command === 'c') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageMessages)) return message.reply('No tienes permisos.');
        const amount = parseInt(args[0]);
        if (isNaN(amount) || amount < 1 || amount > 100) return message.reply('Pon un número entre 1 y 100.');
        try {
            const deleted = await message.channel.bulkDelete(amount, true);
            const msg = await message.channel.send(`🧹 Borré **${deleted.size}** mensajes.`);
            setTimeout(() => msg.delete().catch(() => {}), 4000);
        } catch (error) { message.reply('Error intentando borrar los mensajes.'); }
    }

    if (command === 'avatar' || command === 'av') {
        const targetUser = message.mentions.users.first() || (args[0] ? client.users.cache.get(args[0]) : message.author);
        if (!targetUser) return message.reply('No encontré a ese usuario.');
        const avatarURL = targetUser.displayAvatarURL({ size: 1024, extension: 'png', forceStatic: false });
        message.reply({ embeds: [new EmbedBuilder().setTitle(`Avatar de ${targetUser.username}`).setImage(avatarURL).setColor(message.member?.displayHexColor || '#2b2d31').setFooter({ text: `Pedido por ${message.author.username}` })] });
    }

    if (command === 'userinfo' || command === 'ui') {
        const targetMember = message.mentions.members.first() || (args[0] ? message.guild.members.cache.get(args[0]) : message.member);
        if (!targetMember) return message.reply('No encontré a ese usuario.');
        const fetchedUser = await targetMember.user.fetch();
        const userFlags = fetchedUser.flags ? fetchedUser.flags.toArray() : [];
        const badgeMap = { Staff: '👨‍💻 Staff de Discord', Partner: '🤝 Partner', Hypesquad: '🎊 Eventos HypeSquad', BugHunterLevel1: '🐛 Cazador de Bugs (Lvl 1)', BugHunterLevel2: '🐛 Cazador de Bugs (Lvl 2)', HypeSquadOnlineHouse1: '🏠 Bravery', HypeSquadOnlineHouse2: '🏠 Brilliance', HypeSquadOnlineHouse3: '🏠 Balance', PremiumEarlySupporter: '💎 Early Supporter', VerifiedBotDeveloper: '🛠️ Desarrollador Verificado', ActiveDeveloper: '💻 Desarrollador Activo' };
        const insignias = userFlags.map(flag => badgeMap[flag] || flag).join('\n') || 'Ninguna insignia';
        const boostDate = targetMember.premiumSince ? `**Boosteando desde:**\n<t:${Math.floor(targetMember.premiumSinceTimestamp / 1000)}:R>` : 'No está boosteando el server';
        const color = targetMember.displayHexColor === '#000000' ? '#2b2d31' : targetMember.displayHexColor;
        const highestRole = targetMember.roles.highest.id === message.guild.id ? 'Ninguno' : targetMember.roles.highest;
        const rolesList = targetMember.roles.cache.filter(r => r.id !== message.guild.id).sort((a, b) => b.position - a.position).map(r => r).join(' ') || 'Sin roles';
        const embed = new EmbedBuilder().setAuthor({ name: `Información de ${fetchedUser.username}`, iconURL: fetchedUser.displayAvatarURL() }).setThumbnail(fetchedUser.displayAvatarURL({ size: 512, forceStatic: false })).setColor(color).addFields(
            { name: 'Fechas de Registro', value: `**Creó su cuenta:** <t:${Math.floor(fetchedUser.createdTimestamp / 1000)}:R>\n**Entró al server:** <t:${Math.floor(targetMember.joinedTimestamp / 1000)}:R>\n`, inline: false },
            { name: 'Insignias', value: insignias, inline: true },
            { name: 'Server Boost', value: boostDate, inline: true },
            { name: 'Rol Más Alto', value: `${highestRole}\n`, inline: false },
            { name: `Roles [${targetMember.roles.cache.size - 1}]`, value: `${rolesList}`, inline: false }
        ).setFooter({ text: `ID: ${fetchedUser.id}` });
        if (fetchedUser.bannerURL()) embed.setImage(fetchedUser.bannerURL({ size: 1024, forceStatic: false }));
        message.reply({ embeds: [embed] });
    }

    if (command === 'nuke' || command === 'n') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) return message.reply('No tienes permiso para esto, prro.');
        const channel = message.channel;
        try {
            const newChannel = await channel.clone({ parent: channel.parentId, position: channel.position });
            await channel.delete();
            await newChannel.send(`🫡 **Este canal fue NUKEADO y reseteado en verguiza por el down de <@${message.author.id}>.**`);
        } catch (error) {
            message.author.send(`❌ **No pude nukear el canal \`#${channel.name}\`.**`).catch(()=>{});
        }
    }

    if (command === 'rolecreate') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageRoles)) return message.reply('No tienes permiso.');
        if (args.length < 1) return message.reply(`Uso: \`${PREFIX}rolecreate Nombre del Rol\``);
        try {
            const newRole = await message.guild.roles.create({ name: args.join(' '), reason: `Creado por ${message.author.tag}` });
            message.reply(`Rol ${newRole} creado exitosamente.`);
        } catch (error) { message.reply('Hubo un error al crear el rol.'); }
    }

    if (command === 'roledelete') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageRoles)) return message.reply('No tienes permiso.');
        if (args.length < 1) return message.reply(`Uso: \`${PREFIX}roledelete @rol\``);
        const roleQuery = args.join(' ').toLowerCase();
        const targetRole = message.mentions.roles.first() || message.guild.roles.cache.get(roleQuery) || message.guild.roles.cache.find(r => r.name.toLowerCase() === roleQuery);
        if (!targetRole) return message.reply('No encontré ese rol.');
        try {
            const roleName = targetRole.name;
            await targetRole.delete(`Borrado por ${message.author.tag}`);
            message.reply(`Rol **${roleName}** borrado de la existencia alv.`);
        } catch (error) { message.reply('Error: Asegúrate de que mi rol esté MÁS ARRIBA que el rol que quieres borrar.'); }
    }

    if (command === 'roleicon') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageRoles)) return message.reply('No tienes permiso.');
        if (args.length < 2) return message.reply(`Uso: \`${PREFIX}roleicon <emoji> @rol\``);
        const emojiArg = args[0];
        const roleQuery = args.slice(1).join(' ').toLowerCase();
        const targetRole = message.mentions.roles.first() || message.guild.roles.cache.get(args[1]) || message.guild.roles.cache.find(r => r.name.toLowerCase() === roleQuery);
        if (!targetRole) return message.reply('No encontré ese rol.');
        try {
            const customEmojiMatch = emojiArg.match(/<a?:[a-zA-Z0-9_]+:(\d+)>/);
            if (customEmojiMatch) await targetRole.setIcon(`https://cdn.discordapp.com/emojis/${customEmojiMatch[1]}.png`);
            else await targetRole.setUnicodeEmoji(emojiArg);
            message.reply(`Icono actualizado para el rol ${targetRole}.`);
        } catch (error) { message.reply('Error: Necesitas Server Boost Lvl 2, o mi rol está por debajo.'); }
    }

    if (command === 'ban' || command === 'b') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.BanMembers)) return message.reply('No tienes permiso de banear.');
        let targetMember = null;
        let reasonArgs = [];
        if (message.reference && message.reference.messageId) {
            const repliedMsg = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
            if (repliedMsg) targetMember = repliedMsg.member;
            reasonArgs = args;
        } else {
            targetMember = message.mentions.members.first();
            if (targetMember) reasonArgs = args.filter(a => !a.includes(targetMember.id));
            else {
                const possibleId = args.find(a => /^\d{17,19}$/.test(a));
                if (possibleId) {
                    targetMember = await message.guild.members.fetch(possibleId).catch(() => null);
                    reasonArgs = args.filter(a => a !== possibleId);
                }
            }
        }
        if (!targetMember) return message.reply('No encontré al usuario.');
        const reason = reasonArgs.join(' ') || 'Sin motivo';
        try {
            await targetMember.ban({ reason });
            message.reply(`🔨 **${targetMember.user.tag}** fue mandado al lobby.\n**Motivo:** ${reason}`);
        } catch (error) { message.reply('Error: Esa persona tiene un rol igual o más alto que yo.'); }
    }

    if (command === 'unban') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.BanMembers)) return message.reply('No tienes permiso.');
        const userId = args.find(a => /^\d{17,19}$/.test(a));
        if (!userId) return message.reply('Necesitas poner la ID del usuario.');
        try {
            await message.guild.members.unban(userId, `Desbaneado por ${message.author.tag}`);
            message.reply(`🕊️ El usuario con ID **${userId}** fue perdonado y desbaneado.`);
        } catch (error) { message.reply('Error al desbanear.'); }
    }

    if (command === 'kick' || command === 'k') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.KickMembers)) return message.reply('No tienes permiso de expulsar.');
        let targetMember = null;
        let reasonArgs = [];
        if (message.reference && message.reference.messageId) {
            const repliedMsg = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
            if (repliedMsg) targetMember = repliedMsg.member;
            reasonArgs = args;
        } else {
            targetMember = message.mentions.members.first();
            if (targetMember) reasonArgs = args.filter(a => !a.includes(targetMember.id));
            else {
                const possibleId = args.find(a => /^\d{17,19}$/.test(a));
                if (possibleId) {
                    targetMember = await message.guild.members.fetch(possibleId).catch(() => null);
                    reasonArgs = args.filter(a => a !== possibleId);
                }
            }
        }
        if (!targetMember) return message.reply('No encontré al usuario.');
        const reason = reasonArgs.join(' ') || 'Sin motivo';
        try {
            await targetMember.kick(reason);
            message.reply(`👢 **${targetMember.user.tag}** fue pateado del server.\n**Motivo:** ${reason}`);
        } catch (error) { message.reply('Error: Esa persona tiene un rol igual o más alto que yo.'); }
    }

    if (command === 'mute' || command === 'm') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) return message.reply('No tienes permiso.');
        let timeArgIndex = args.findIndex(a => /^\d+[mhd]$/i.test(a));
        let timeStr = '10m';
        if (timeArgIndex !== -1) { timeStr = args[timeArgIndex]; args.splice(timeArgIndex, 1); }
        const timeVal = parseInt(timeStr.slice(0, -1));
        const timeUnit = timeStr.slice(-1).toLowerCase();
        let ms = timeVal * 60000;
        if (timeUnit === 'h') ms = timeVal * 3600000;
        if (timeUnit === 'd') ms = timeVal * 86400000;
        let targetMember = null;
        let reasonArgs = [];
        if (message.reference && message.reference.messageId) {
            const repliedMsg = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
            if (repliedMsg) targetMember = repliedMsg.member;
            reasonArgs = args;
        } else {
            targetMember = message.mentions.members.first();
            if (targetMember) reasonArgs = args.filter(a => !a.includes(targetMember.id));
            else {
                const possibleId = args.find(a => /^\d{17,19}$/.test(a));
                if (possibleId) {
                    targetMember = await message.guild.members.fetch(possibleId).catch(() => null);
                    reasonArgs = args.filter(a => a !== possibleId);
                }
            }
        }
        if (!targetMember) return message.reply('No encontré al usuario.');
        const reason = reasonArgs.join(' ') || 'Sin motivo';
        try {
            await targetMember.timeout(ms, reason);
            message.reply(`🤐 **${targetMember.user.tag}** fue silenciado por ${timeStr}.\n**Motivo:** ${reason}`);
        } catch (error) { message.reply('Error: Esa persona tiene un rol igual o más alto que yo.'); }
    }

    if (command === 'unmute' || command === 'um') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) return message.reply('No tienes permiso.');
        let targetMember = null;
        if (message.reference && message.reference.messageId) {
            const repliedMsg = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
            if (repliedMsg) targetMember = repliedMsg.member;
        } else {
            targetMember = message.mentions.members.first();
            if (!targetMember) {
                const possibleId = args.find(a => /^\d{17,19}$/.test(a));
                if (possibleId) targetMember = await message.guild.members.fetch(possibleId).catch(() => null);
            }
        }
        if (!targetMember) return message.reply('No encontré al usuario.');
        try {
            await targetMember.timeout(null, `Desmuteado por ${message.author.tag}`);
            message.reply(`🔊 **${targetMember.user.tag}** ha sido desmuteado. Ya puede hablar el wey.`);
        } catch (error) { message.reply('Error al desmutear.'); }
    }
});

client.login(process.env.DISCORD_TOKEN);
